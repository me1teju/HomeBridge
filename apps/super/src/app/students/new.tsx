import { MaterialIcons } from '@expo/vector-icons';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { OperatorSelect } from '@/components/OperatorSelect';
import { FeeRecharge, feeNeed, useContactFee } from '@/components/ContactFee';
import { Button, Card, Field, Message, Page } from '@/components/ui';
import { confirm } from '@/lib/confirm';
import { sayRecharge } from '@/lib/speak';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';
import { prettyTokens } from '@/lib/types';
import { canSimulate, isEnabled, isSupported, openNfcSettings } from '@/services/cardReader';
import { useCardTap } from '@/services/useCardTap';
import { cardProblemText } from '@/lib/cards';
import { isCardOnPhone } from '@/services/cardReader';
import { goHomeCardRemoved, useCardHeld } from '@/services/useCardHeld';

// Add student (cards, 2026-12-02): a card is REQUIRED.
// Step 1: tap the new student's card (lookup_card says whether it's free).
// Step 2: student ID, name and 1–3 parent contacts → create_student_with_card (one save).
// Home can open this screen with ?card=<UID> to skip step 1.

type CardOwner = { student_id: string; student_code: string; name: string; balance: number };

type Step =
  | { kind: 'tap' }
  | { kind: 'checking'; uid: string }
  | { kind: 'owned'; uid: string; owner: CardOwner } // card belongs to another student
  | { kind: 'confirmMove'; uid: string; owner: CardOwner }
  | { kind: 'form'; uid: string; moveFrom: CardOwner | null };

// What the card functions send back (see migration 20261202094442_student_cards.sql).
type CardResult = {
  ok: boolean;
  error?: string;
  message?: string;
  status?: 'unassigned' | 'assigned' | 'blocked' | 'other_zone';
  card_uid?: string;
  student_id?: string;
  student_code?: string;
  name?: string;
  balance?: number;
};

type Parent = { name: string; phone: string };

const MAX_PARENTS = 3; // the server accepts 1 to 3 here; more can be added on the student's page
const OFFLINE = 'Could not save. Please check your internet and try again.';

// Problems that are about the card: go back to step 1 and show the message there.
const CARD_PROBLEMS = ['card_in_use', 'card_blocked', 'other_zone', 'invalid_card', 'student_on_call'];

// A failed request because there's no internet (no answer from the server at all).
function isOffline(error: { message?: string; code?: string } | null) {
  return !!error && !error.code && /network|fetch/i.test(error.message ?? '');
}

function ownerOf(r: CardResult): CardOwner {
  return { student_id: r.student_id!, student_code: r.student_code!, name: r.name!, balance: Number(r.balance ?? 0) };
}

export default function NewStudentScreen() {
  const { card } = useLocalSearchParams<{ card?: string }>();
  const [step, setStep] = useState<Step>({ kind: 'tap' });
  const [tapMsg, setTapMsg] = useState<string | null>(null);

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  // Super users choose the student's campus (they log in only at that campus's kiosks).
  const [zoneId, setZoneId] = useState<string | null>(null);
  const [parents, setParents] = useState<Parent[]>([{ name: '', phone: '' }]);
  const [formMsg, setFormMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [existing, setExisting] = useState<CardOwner | null>(null); // imported student without a card
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const nfc = useNfcState();
  // Contact fee (2026-12-07): when on, the parents cost tokens and a new student has 0, so the
  // first recharge is taken on this screen, in the same save.
  const { fee, reload: reloadFee } = useContactFee();
  const [recharge, setRecharge] = useState<number | null>(null);

  // From the card tap until the student is saved, the card must stay on the phone
  // (correction list item 4): taken away → the action stops and the app goes back to Home.
  useCardHeld(step.kind === 'tap' || step.kind === 'checking' ? null : step.uid, !done);

  // ---- Step 1: a card was tapped (or passed in from Home) ----
  async function checkCard(uid: string) {
    setTapMsg(null);
    setStep({ kind: 'checking', uid });
    const { data, error } = await supabase.rpc('lookup_card', { p_uid: uid });
    if (error) {
      setStep({ kind: 'tap' });
      return setTapMsg(isOffline(error) ? 'Could not check the card. Please check your internet and try again.' : error.message);
    }
    const r = data as CardResult;
    if (!r.ok) {
      setStep({ kind: 'tap' });
      return setTapMsg(r.message ?? 'Could not check the card.');
    }
    const cardUid = r.card_uid ?? uid;
    if (r.status === 'unassigned') return setStep({ kind: 'form', uid: cardUid, moveFrom: null });
    if (r.status === 'assigned') return setStep({ kind: 'owned', uid: cardUid, owner: ownerOf(r) });
    setStep({ kind: 'tap' });
    setTapMsg(
      r.status === 'blocked'
        ? 'This card was reported lost or damaged and can’t be used. Use another card.'
        : 'This card belongs to another campus. Use another card.',
    );
  }

  useCardTap((uid) => {
    if (step.kind === 'tap' || step.kind === 'owned') checkCard(uid);
  });

  // Opened from Home with a card: start with that card.
  const startedWithCard = useRef(false);
  useEffect(() => {
    if (card && !startedWithCard.current) {
      startedWithCard.current = true;
      checkCard(card);
    }
    // Runs once, for the card Home passed in (checkCard only uses state setters).
  }, [card]);

  function changeCard() {
    setExisting(null);
    setFormMsg(null);
    setTapMsg(null);
    setStep({ kind: 'tap' });
  }

  // A card problem found while saving: back to step 1 with the server's message.
  function cardProblem(message: string) {
    setExisting(null);
    setFormMsg(null);
    setStep({ kind: 'tap' });
    setTapMsg(message);
  }

  // ---- Step 2: the form ----
  const parentsOk =
    parents.length > 0 && parents.every((p) => p.name.trim() !== '' && p.phone.length === 10);
  const canSave = code.trim() !== '' && name.trim() !== '' && zoneId !== null && parentsOk && !done;

  function setParent(i: number, change: Partial<Parent>) {
    setParents((list) => list.map((p, j) => (j === i ? { ...p, ...change } : p)));
  }

  const parentsForServer = () => parents.map((p) => ({ name: p.name.trim(), phone: p.phone }));
  const feeOn = (fee ?? 0) > 0;
  const missing = feeOn ? feeNeed(fee!, parents.length, 0) : 0; // a new student has 0 tokens
  const feeOk = fee !== null && (recharge ?? 0) >= missing;

  async function onSave() {
    if (step.kind !== 'form' || !canSave || !feeOk || busy) return; // also blocks Enter and double taps
    if (feeOn && recharge) {
      const ok = await confirm(
        `Recharge ${recharge} tokens?`,
        `Collect ₹${recharge} in cash first.\nParents: ${fee! * parents.length} tokens (${fee} each).\n` +
          `The new student will have ${prettyTokens(recharge - fee! * parents.length)} tokens.`,
        `Recharge ${recharge}`,
      );
      if (!ok) return;
    }
    if (!isCardOnPhone(step.uid)) return goHomeCardRemoved(); // card must still be on the phone
    setBusy(true);
    setFormMsg(null);
    setExisting(null);
    // One save: student + parents + card. The server checks the ID format, that the ID
    // isn't used, the contacts, and that the card is still free (or moves it).
    const { data, error } = await supabase.rpc('create_student_with_card', {
      p_student_code: code,
      p_full_name: name,
      p_zone_id: zoneId,
      p_uid: step.uid,
      p_parents: parentsForServer(),
      p_move: step.moveFrom !== null,
      p_recharge: feeOn ? recharge : null,
    });
    if (error) {
      setBusy(false);
      return setFormMsg({ text: isOffline(error) ? OFFLINE : error.message, ok: false });
    }
    const r = data as CardResult;
    if (!r.ok) {
      setBusy(false);
      if (r.error === 'recharge_needed') reloadFee(); // the fee may have changed meanwhile
      if (r.error && CARD_PROBLEMS.includes(r.error)) return cardProblem(cardProblemText(r));
      if (r.error === 'student_exists_without_card') setExisting(ownerOf(r));
      return setFormMsg({ text: r.message ?? 'Could not save.', ok: false });
    }
    setDone(true);
    setFormMsg({ text: '✓ Student added, card linked.', ok: true });
    if (feeOn && recharge) sayRecharge(recharge, Number(r.balance ?? 0)); // balance after the parents' fees
    // Open the new student's page (recharge, contacts…).
    setTimeout(() => router.replace({ pathname: '/students/[id]', params: { id: r.student_id! } }), 900);
  }

  // The student ID belongs to a student (e.g. imported) who has no card yet: give them this card.
  async function giveToExisting() {
    if (step.kind !== 'form' || !existing || busy) return;
    const { count, error: countError } = await supabase
      .from('student_contacts')
      .select('id', { count: 'exact', head: true })
      .eq('student_id', existing.student_id);
    if (countError) return setFormMsg({ text: isOffline(countError) ? OFFLINE : countError.message, ok: false });
    const hasParents = (count ?? 0) > 0;
    if (!hasParents && !parentsOk) {
      return setFormMsg({ text: `${existing.name} has no parent contacts yet. Fill in at least one above first.`, ok: false });
    }

    const lines = [`The card goes to ${existing.name} (${existing.student_code}).`];
    if (step.moveFrom) {
      lines.push(
        `${step.moveFrom.name}'s ${prettyTokens(step.moveFrom.balance)} tokens will be reset to 0 and they will have no card. ` +
          `${existing.name}'s ${prettyTokens(existing.balance)} tokens will also be reset to 0.`,
      );
    }
    lines.push(hasParents ? `${existing.name}'s parent contacts stay as they are.` : 'The parent contacts above are saved for them.');
    const ok = await confirm('Give this card?', lines.join('\n'), step.moveFrom ? 'Reset tokens and give card' : 'Give card');
    if (!ok) return;
    if (!isCardOnPhone(step.uid)) return goHomeCardRemoved(); // card must still be on the phone

    setBusy(true);
    setFormMsg(null);
    const { data, error } = await supabase.rpc('assign_card', {
      p_student_id: existing.student_id,
      p_uid: step.uid,
      p_parents: hasParents ? null : parentsForServer(),
      p_move: step.moveFrom !== null,
      p_recharge: feeOn && !hasParents ? recharge : null, // the server says if it isn't enough
    });
    if (error) {
      setBusy(false);
      return setFormMsg({ text: isOffline(error) ? OFFLINE : error.message, ok: false });
    }
    const r = data as CardResult;
    if (!r.ok) {
      setBusy(false);
      if (r.error && CARD_PROBLEMS.includes(r.error)) return cardProblem(cardProblemText(r));
      return setFormMsg({ text: r.message ?? 'Could not save.', ok: false });
    }
    setDone(true);
    setFormMsg({ text: `✓ Card linked to ${existing.name}.`, ok: true });
    const id = existing.student_id;
    setTimeout(() => router.replace({ pathname: '/students/[id]', params: { id } }), 900);
  }

  // ---- Screens ----
  if (step.kind === 'tap' || step.kind === 'checking') {
    return (
      <Page>
        <Card title="Step 1: the student's card">
          <View style={styles.tapBox}>
            <MaterialIcons name="contactless" size={72} color={colors.primary} />
            <Text style={styles.tapText}>Tap the new student's card on the back of the phone</Text>
            {step.kind === 'checking' ? (
              <View style={styles.row}>
                <ActivityIndicator color={colors.primary} />
                <Text style={styles.muted}>Checking card {step.uid}…</Text>
              </View>
            ) : null}
          </View>

          {nfc === 'off' ? (
            <View style={styles.notice}>
              <Text style={styles.noticeTitle}>NFC is off</Text>
              <Text style={styles.muted}>Switch NFC on so the phone can read the card.</Text>
              <Button title="Turn on" onPress={openNfcSettings} />
            </View>
          ) : nfc === 'unsupported' ? (
            <View style={styles.notice}>
              <Text style={styles.noticeTitle}>This phone can't read cards</Text>
              <Text style={styles.muted}>Use a phone with NFC to add students.</Text>
              {canSimulate ? <Text style={styles.testNote}>Test app: use the "Simulate card" button.</Text> : null}
            </View>
          ) : null}

          <Message text={tapMsg} />
        </Card>
      </Page>
    );
  }

  if (step.kind === 'owned' || step.kind === 'confirmMove') {
    const o = step.owner;
    return (
      <Page>
        <Card title="This card is already in use">
          <Text style={styles.body}>
            This card belongs to <Text style={styles.bold}>{o.name}</Text> ({o.student_code}), {prettyTokens(o.balance)} tokens.
          </Text>
          {step.kind === 'owned' ? (
            <>
              <Button title="Use another card" variant="secondary" onPress={changeCard} />
              <Button
                title="Move card to the new student"
                onPress={() => setStep({ kind: 'confirmMove', uid: step.uid, owner: o })}
              />
            </>
          ) : (
            <View style={styles.warning}>
              <Text style={styles.warningText}>
                {o.name}'s {prettyTokens(o.balance)} tokens will be reset to 0 and they will have no card.
              </Text>
              <Button
                title="Reset tokens and continue"
                variant="danger"
                onPress={() => setStep({ kind: 'form', uid: step.uid, moveFrom: o })}
              />
              <Button title="Cancel" variant="secondary" onPress={() => setStep({ kind: 'owned', uid: step.uid, owner: o })} />
            </View>
          )}
        </Card>
      </Page>
    );
  }

  // step.kind === 'form'
  return (
    <Page>
      <Card>
        <View style={styles.cardRow}>
          <MaterialIcons name="check-circle" size={28} color={colors.success} />
          <View style={{ flex: 1 }}>
            <Text style={styles.cardReady}>Card {step.uid} ready</Text>
            {step.moveFrom ? (
              <Text style={styles.muted}>
                Moving from {step.moveFrom.name} ({step.moveFrom.student_code}): their {prettyTokens(step.moveFrom.balance)} tokens will be reset to 0.
              </Text>
            ) : null}
          </View>
          {!busy && !done ? (
            <Pressable onPress={changeCard} hitSlop={8}>
              <Text style={styles.link}>Change card</Text>
            </Pressable>
          ) : null}
        </View>
      </Card>

      <Card title="New student">
        <Field
          label="Student ID (as printed on the ID card)"
          value={code}
          onChangeText={(t) => setCode(t.toUpperCase())}
          placeholder="e.g. 22CS101"
          autoCapitalize="characters"
          autoCorrect={false}
          editable={!busy && !done}
        />
        <Field
          label="Full name"
          value={name}
          onChangeText={setName}
          placeholder="e.g. Ravi Kumar"
          autoCapitalize="words"
          editable={!busy && !done}
        />
        <OperatorSelect
          label="Campus"
          value={zoneId}
          onChange={setZoneId}
          noneLabel="Choose a campus"
          operatorsOnly
          activeOnly
        />
      </Card>

      <Card title={`Parent contacts (1 to ${MAX_PARENTS})`}>
        <Text style={styles.muted}>
          The numbers this student can call.{' '}
          {feeOn ? `Each one costs ${fee} tokens (see below).` : 'Adding them now is free.'} More can be added later on
          the student's page.
        </Text>
        {parents.map((p, i) => (
          <View key={i} style={styles.parent}>
            <View style={styles.row}>
              <Text style={styles.slotLabel}>Contact {i + 1}</Text>
              {i > 0 && !busy && !done ? (
                <Pressable onPress={() => setParents((list) => list.filter((_, j) => j !== i))} hitSlop={8}>
                  <Text style={styles.remove}>Remove</Text>
                </Pressable>
              ) : null}
            </View>
            <Field
              label="Name"
              value={p.name}
              onChangeText={(t) => setParent(i, { name: t })}
              placeholder="e.g. Mother"
              editable={!busy && !done}
            />
            <Field
              label="Mobile number (10 digits)"
              value={p.phone}
              onChangeText={(t) => setParent(i, { phone: t.replace(/\D/g, '').slice(0, 10) })} // digits only, max 10
              maxLength={10}
              placeholder="9876543210"
              keyboardType="phone-pad"
              inputMode="tel"
              editable={!busy && !done}
            />
            {p.phone.length > 0 && p.phone.length !== 10 ? (
              <Text style={styles.phoneHint}>{p.phone.length} of 10 digits. Enter all 10 digits to save.</Text>
            ) : null}
          </View>
        ))}
        {parents.length < MAX_PARENTS && !busy && !done ? (
          <Button
            title="+ Add another contact"
            variant="secondary"
            onPress={() => setParents((list) => [...list, { name: '', phone: '' }])}
          />
        ) : null}
      </Card>

      {feeOn ? (
        <FeeRecharge
          fee={fee!}
          parentCount={parents.length}
          balance={0}
          value={recharge}
          onChange={setRecharge}
          editable={!busy && !done}
        />
      ) : null}

      {formMsg ? <Message text={formMsg.text} kind={formMsg.ok ? 'success' : 'error'} /> : null}
      {existing && !done ? (
        <Button title={`Give this card to ${existing.name} instead`} onPress={giveToExisting} busy={busy} />
      ) : null}
      <Button title="Add student" onPress={onSave} disabled={!canSave || !feeOk || busy} busy={busy} />
    </Page>
  );
}

// Is the phone's NFC usable? Checked again when the user comes back from the settings.
function useNfcState() {
  const [state, setState] = useState<'checking' | 'ready' | 'off' | 'unsupported'>('checking');
  const check = useCallback(async () => {
    if (!(await isSupported())) return setState('unsupported');
    setState((await isEnabled()) ? 'ready' : 'off');
  }, []);
  useFocusEffect(
    useCallback(() => {
      check();
      const sub = AppState.addEventListener('change', (s) => s === 'active' && check());
      return () => sub.remove();
    }, [check]),
  );
  return state;
}

const styles = StyleSheet.create({
  tapBox: { alignItems: 'center', paddingVertical: 24, gap: 14 },
  tapText: { fontSize: 18, fontWeight: '700', color: colors.text, textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, justifyContent: 'space-between' },
  muted: { fontSize: 14, color: colors.muted },
  body: { fontSize: 16, color: colors.text, marginBottom: 12 },
  bold: { fontWeight: '700' },
  notice: { backgroundColor: colors.background, borderRadius: 10, padding: 12, gap: 6, marginTop: 8 },
  noticeTitle: { fontSize: 16, fontWeight: '700', color: colors.danger },
  testNote: { fontSize: 13, color: colors.muted, fontStyle: 'italic' },
  warning: { backgroundColor: colors.dangerBg, borderRadius: radius, padding: 12, gap: 6 },
  warningText: { fontSize: 15, fontWeight: '600', color: colors.danger },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardReady: { fontSize: 17, fontWeight: '700', color: colors.text },
  link: { color: colors.primary, fontWeight: '700' },
  parent: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12, marginTop: 12 },
  slotLabel: { fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase' },
  remove: { color: colors.danger, fontWeight: '600' },
  phoneHint: { fontSize: 13, color: colors.danger, marginTop: -6, marginBottom: 6 },
});
