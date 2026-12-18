import { MaterialIcons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { FeeRecharge, feeNeed, useContactFee } from '@/components/ContactFee';
import { OperatorSelect } from '@/components/OperatorSelect';
import { Button, Card, Field, Message, Page } from '@/components/ui';
import { cardProblemText, isOffline, useNfcState, type CardResult } from '@/lib/cards';
import { confirm } from '@/lib/confirm';
import { sayRecharge } from '@/lib/speak';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';
import { prettyTokens } from '@/lib/types';
import { canSimulate, isCardOnPhone, openNfcSettings } from '@/services/cardReader';
import { useCardTap } from '@/services/useCardTap';
import { goHomeCardRemoved, useCardHeld } from '@/services/useCardHeld';

// Add student (roll numbers, 2026-12-17): every new card is a NEW student.
// Step 1: tap a card nobody has (lookup_card says whether it's free).
// Step 2: name, 1–5 parent contacts (and a recharge when the contact fee is on).
// Step 3: the server makes the roll number (add_student_with_card); it is shown large so
//         staff can tell the student. Nobody types a student ID.
// A lost or damaged card: the student is simply added again with a new card.
// Home can open this screen with ?card=<UID> to skip step 1.

type Step =
  | { kind: 'tap' }
  | { kind: 'checking'; uid: string }
  | { kind: 'form'; uid: string }
  | { kind: 'done'; studentId: string; roll: string; name: string; balance: number };

type Parent = { name: string; phone: string };

const MAX_PARENTS = 5; // must match card_parents_check() (1 to 5)
const OFFLINE = 'Could not save. Please check your internet and try again.';

// Problems that are about the card: go back to step 1 and show the message there.
const CARD_PROBLEMS = ['card_in_use', 'card_blocked', 'invalid_card'];

export default function NewStudentScreen() {
  const { card } = useLocalSearchParams<{ card?: string }>();
  const [step, setStep] = useState<Step>({ kind: 'tap' });
  const [tapMsg, setTapMsg] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [parents, setParents] = useState<Parent[]>([{ name: '', phone: '' }]);
  const [formMsg, setFormMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Super users choose the student's campus (its code starts the roll number).
  const [zoneId, setZoneId] = useState<string | null>(null);

  const nfc = useNfcState();
  // Contact fee (2026-12-07): when on, the parents cost tokens and a new student has 0, so the
  // first recharge is taken on this screen, in the same save.
  const { fee, reload: reloadFee } = useContactFee();
  const [recharge, setRecharge] = useState<number | null>(null);

  // From the card tap until the student is saved, the card must stay on the phone:
  // taken away → the action stops and the app goes back to Home.
  useCardHeld(step.kind === 'form' ? step.uid : null, step.kind === 'form');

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
    if (r.status === 'unassigned') return setStep({ kind: 'form', uid: r.card_uid ?? uid });
    setStep({ kind: 'tap' });
    setTapMsg(
      r.status === 'assigned'
        ? `This card already belongs to ${r.name} (${r.student_code}). Use a new card.`
        : r.status === 'blocked'
          ? 'This card is blocked and can’t be given to a new student. Use a new card.'
          : 'This card belongs to another campus. Use a new card.',
    );
  }

  useCardTap((uid) => {
    if (step.kind === 'tap') checkCard(uid);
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
    setFormMsg(null);
    setTapMsg(null);
    setStep({ kind: 'tap' });
  }

  // ---- Step 2: the form ----
  const parentsOk = parents.length > 0 && parents.every((p) => p.name.trim() !== '' && p.phone.length === 10);
  const canSave = name.trim() !== '' && zoneId !== null && parentsOk;

  function setParent(i: number, change: Partial<Parent>) {
    setParents((list) => list.map((p, j) => (j === i ? { ...p, ...change } : p)));
  }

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
    // One save: roll number + student + recharge + parents + card. The server checks that the
    // card is still free and makes the roll number.
    const { data, error } = await supabase.rpc('add_student_with_card', {
      p_full_name: name,
      p_uid: step.uid,
      p_parents: parents.map((p) => ({ name: p.name.trim(), phone: p.phone })),
      p_zone_id: zoneId,
      p_recharge: feeOn ? recharge : null,
    });
    setBusy(false);
    if (error) return setFormMsg(isOffline(error) ? OFFLINE : error.message);
    const r = data as CardResult;
    if (!r.ok) {
      if (r.error === 'recharge_needed') reloadFee(); // the fee may have changed meanwhile
      if (r.error && CARD_PROBLEMS.includes(r.error)) {
        setStep({ kind: 'tap' });
        return setTapMsg(cardProblemText(r));
      }
      return setFormMsg(r.message ?? 'Could not save.');
    }
    if (feeOn && recharge) sayRecharge(recharge, Number(r.balance ?? 0)); // balance after any parent fees
    setStep({ kind: 'done', studentId: r.student_id!, roll: r.student_code!, name: r.name!, balance: Number(r.balance ?? 0) });
  }

  // ---- Screens ----
  if (step.kind === 'done') {
    return (
      <Page>
        <Card>
          <View style={styles.doneBox}>
            <MaterialIcons name="check-circle" size={56} color={colors.success} />
            <Text style={styles.doneTitle}>{step.name} added</Text>
            <Text style={styles.muted}>Roll number</Text>
            <Text style={styles.roll} selectable>
              {step.roll}
            </Text>
            <Text style={styles.body}>Tell the student their roll number. Their card is ready to use.</Text>
            <Text style={styles.muted}>To add tokens, open the student and recharge.</Text>
            <Text style={styles.muted}>{prettyTokens(step.balance)} tokens</Text>
          </View>
          <Button
            title="Open student"
            onPress={() => router.replace({ pathname: '/students/[id]', params: { id: step.studentId } })}
          />
          <Button title="Done" variant="secondary" onPress={() => router.back()} />
        </Card>
      </Page>
    );
  }

  if (step.kind === 'tap' || step.kind === 'checking') {
    return (
      <Page>
        <Card title="Step 1: the student's new card">
          <View style={styles.tapBox}>
            <MaterialIcons name="contactless" size={72} color={colors.primary} />
            <Text style={styles.tapText}>Tap the new card on the back of the phone</Text>
            <Text style={styles.muted}>
              Lost or damaged card? Add the student again with a new card. They get a new roll number.
            </Text>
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

  // step.kind === 'form'
  return (
    <Page>
      <Card>
        <View style={styles.cardRow}>
          <MaterialIcons name="check-circle" size={28} color={colors.success} />
          <Text style={[styles.cardReady, { flex: 1 }]}>Card {step.uid} ready</Text>
          {!busy ? (
            <Pressable onPress={changeCard} hitSlop={8}>
              <Text style={styles.link}>Change card</Text>
            </Pressable>
          ) : null}
        </View>
      </Card>

      <Card title="New student">
        <Field
          label="Full name"
          value={name}
          onChangeText={setName}
          placeholder="e.g. Ravi Kumar"
          autoCapitalize="words"
          editable={!busy}
        />
        <OperatorSelect
          label="Campus"
          value={zoneId}
          onChange={setZoneId}
          noneLabel="Choose a campus"
          operatorsOnly
          activeOnly
        />
        <Text style={styles.muted}>The roll number is made automatically when you save.</Text>
      </Card>

      <Card title={`Parent contacts (1 to ${MAX_PARENTS})`}>
        <Text style={styles.muted}>
          The numbers this student can call. {feeOn ? `Each one costs ${fee} tokens (see below).` : 'Adding them is free.'}
        </Text>
        {parents.map((p, i) => (
          <View key={i} style={styles.parent}>
            <View style={styles.row}>
              <Text style={styles.slotLabel}>Contact {i + 1}</Text>
              {i > 0 && !busy ? (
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
              editable={!busy}
            />
            <Field
              label="Mobile number (10 digits)"
              value={p.phone}
              onChangeText={(t) => setParent(i, { phone: t.replace(/\D/g, '').slice(0, 10) })} // digits only, max 10
              maxLength={10}
              placeholder="9876543210"
              keyboardType="phone-pad"
              inputMode="tel"
              editable={!busy}
            />
            {p.phone.length > 0 && p.phone.length !== 10 ? (
              <Text style={styles.phoneHint}>{p.phone.length} of 10 digits. Enter all 10 digits to save.</Text>
            ) : null}
          </View>
        ))}
        {parents.length < MAX_PARENTS && !busy ? (
          <Button
            title="+ Add another contact"
            variant="secondary"
            onPress={() => setParents((list) => [...list, { name: '', phone: '' }])}
          />
        ) : null}
      </Card>

      {feeOn ? (
        <FeeRecharge fee={fee!} parentCount={parents.length} balance={0} value={recharge} onChange={setRecharge} editable={!busy} />
      ) : null}

      <Message text={formMsg} />
      <Button title="Add student" onPress={onSave} disabled={!canSave || !feeOk || busy} busy={busy} />
    </Page>
  );
}

const styles = StyleSheet.create({
  tapBox: { alignItems: 'center', paddingVertical: 24, gap: 14 },
  tapText: { fontSize: 18, fontWeight: '700', color: colors.text, textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, justifyContent: 'space-between' },
  muted: { fontSize: 14, color: colors.muted, textAlign: 'center' },
  body: { fontSize: 16, color: colors.text, textAlign: 'center' },
  notice: { backgroundColor: colors.background, borderRadius: 10, padding: 12, gap: 6, marginTop: 8 },
  noticeTitle: { fontSize: 16, fontWeight: '700', color: colors.danger },
  testNote: { fontSize: 13, color: colors.muted, fontStyle: 'italic' },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardReady: { fontSize: 17, fontWeight: '700', color: colors.text },
  link: { color: colors.primary, fontWeight: '700' },
  parent: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12, marginTop: 12 },
  slotLabel: { fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase' },
  remove: { color: colors.danger, fontWeight: '600' },
  phoneHint: { fontSize: 13, color: colors.danger, marginTop: -6, marginBottom: 6 },
  doneBox: { alignItems: 'center', gap: 8, paddingVertical: 12 },
  doneTitle: { fontSize: 20, fontWeight: '700', color: colors.text },
  roll: { fontSize: 34, fontWeight: '800', color: colors.primary, letterSpacing: 2 },
});
