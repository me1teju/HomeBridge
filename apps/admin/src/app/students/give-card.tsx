import { MaterialIcons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { FeeRecharge, feeNeed, useContactFee } from '@/components/ContactFee';
import { ParentsForm } from '@/components/ParentsForm';
import { ResetConfirm } from '@/components/ResetConfirm';
import { Button, Card, Message, Page } from '@/components/ui';
import {
  CARD_PROBLEM_CODES,
  cardProblemText,
  isOffline,
  parentsForServer,
  parentsValid,
  useNfcState,
  type CardResult,
  type ParentInput,
} from '@/lib/cards';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';
import { prettyTokens, type Student } from '@/lib/types';
import { canSimulate, openNfcSettings, showCardToast } from '@/services/cardReader';
import { useCardTap } from '@/services/useCardTap';
import { isCardOnPhone } from '@/services/cardReader';
import { goHomeCardRemoved, useCardHeld } from '@/services/useCardHeld';

// Give a card to a student who has none ("Give card" on their page, or the "No card yet" list).
//  * tap a card (or it comes from Home as ?card=<UID>); preview_card_change checks it
//  * free card: no token change
//  * another student's card: it MOVES. Before saving, a fresh preview fills the red confirm
//    ("<A>'s x tokens and <B>'s y tokens will be reset to 0. <A> will have no card.")
//  * blocked / other campus / on a call…: say why, ask for another card
//  * no parent contacts yet: 1–3 here (free)
//  * ONE save: assign_card
const OFFLINE_SAVE = 'Could not save. Please check your internet and try again.';
const OFFLINE_CARD = 'No internet – can’t read this card now.';

type Confirm = { title: string; lines: string[] };

export default function GiveCardScreen() {
  const { studentId, card } = useLocalSearchParams<{ studentId: string; card?: string }>();
  const [student, setStudent] = useState<Student | null>(null);
  const [hasParents, setHasParents] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [uid, setUid] = useState<string | null>(null);
  const [preview, setPreview] = useState<CardResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [cardMsg, setCardMsg] = useState<string | null>(null);

  const [parents, setParents] = useState<ParentInput[]>([{ name: '', phone: '' }]);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [confirmBox, setConfirmBox] = useState<Confirm | null>(null);
  const nfc = useNfcState();
  // Contact fee (2026-12-07): with no parents yet and the fee on, the recharge is taken here too.
  const { fee, reload: reloadFee } = useContactFee();
  const [recharge, setRecharge] = useState<number | null>(null);

  // Once a card is chosen (or came from Home) it must stay on the phone until it is given
  // (correction list item 4): taken away → the action stops and the app goes back to Home.
  useCardHeld(uid, !done);

  // The student and whether they already have parent contacts.
  useEffect(() => {
    (async () => {
      const [s, c] = await Promise.all([
        supabase
          .from('students')
          .select('id, student_code, full_name, balance, is_blocked, blocked_reason, created_at')
          .eq('id', studentId)
          .is('deleted_at', null)
          .maybeSingle(),
        supabase.from('student_contacts').select('id', { count: 'exact', head: true }).eq('student_id', studentId),
      ]);
      if (s.error || c.error) {
        const e = s.error ?? c.error;
        return setLoadError(isOffline(e) ? 'No internet. Please check your internet and try again.' : e!.message);
      }
      if (!s.data) return setLoadError("This student doesn't exist (it may have been deleted).");
      setStudent(s.data as Student);
      setHasParents((c.count ?? 0) > 0);
    })();
  }, [studentId]);

  // What would giving this card do? (Changes nothing.)
  const runPreview = useCallback(
    async (cardUid: string): Promise<CardResult | null> => {
      const { data, error } = await supabase.rpc('preview_card_change', {
        p_student_id: studentId,
        p_uid: cardUid,
        p_action: 'give',
      });
      if (error) {
        setCardMsg(isOffline(error) ? OFFLINE_CARD : error.message);
        return null;
      }
      return data as CardResult;
    },
    [studentId],
  );

  const check = useCallback(
    async (cardUid: string) => {
      setChecking(true);
      setCardMsg(null);
      setMsg(null);
      setPreview(null);
      setUid(null);
      const r = await runPreview(cardUid);
      setChecking(false);
      if (!r) return;
      if (!r.ok) return setCardMsg(cardProblemText(r, student?.full_name));
      setUid(r.card_uid ?? cardUid);
      setPreview(r);
    },
    [runPreview, student],
  );

  useEffect(() => {
    if (card && student) check(card);
    // Once the student is loaded: check the card Home passed in.
  }, [card, student]);

  // "Give card" was pressed to get here, so taps count: until a card is chosen.
  useCardTap((tapped) => {
    if (checking || busy || done) return;
    if (preview) return showCardToast('A card is already chosen. Tap "Change card" to use another one.');
    check(tapped);
  });

  const needsMove = preview?.needs_move === true;
  // After a card move this student's tokens become 0 before the fees.
  const feeBalance = needsMove ? 0 : Number(student?.balance ?? 0);
  const showFee = hasParents === false && (fee ?? 0) > 0;
  const missing = showFee ? feeNeed(fee!, parents.length, feeBalance) : 0;
  const canGive =
    !!preview && !busy && !done && fee !== null &&
    (hasParents === true || (hasParents === false && parentsValid(parents))) &&
    (recharge ?? 0) >= missing;

  // Give: a free card is saved straight away; a moving card needs the red confirm first,
  // with the amounts from a fresh preview (balances may have changed since the tap).
  async function onGive() {
    if (!canGive || !uid || !student) return;
    if (!needsMove) return save(false);
    setBusy(true);
    const r = await runPreview(uid);
    setBusy(false);
    if (!r) return;
    if (!r.ok) {
      setPreview(null);
      setUid(null);
      return setCardMsg(cardProblemText(r, student.full_name));
    }
    setPreview(r);
    if (!r.needs_move) return save(false); // the card became free meanwhile: nothing to reset
    const from = (r.resets ?? []).find((x) => x.loses_card);
    const to = (r.resets ?? []).find((x) => !x.loses_card);
    setConfirmBox({
      title: `Move card from ${from?.name ?? 'another student'}?`,
      lines: [
        `${from?.name}'s ${prettyTokens(from?.balance ?? 0)} tokens and ${to?.name ?? student.full_name}'s ${prettyTokens(
          to?.balance ?? student.balance,
        )} tokens will be reset to 0.`,
        `${from?.name} will have no card.`,
      ],
    });
  }

  async function save(move: boolean) {
    if (!uid || !student) return;
    if (!isCardOnPhone(uid)) return goHomeCardRemoved(); // card must still be on the phone
    setBusy(true);
    setMsg(null);
    const { data, error } = await supabase.rpc('assign_card', {
      p_student_id: student.id,
      p_uid: uid,
      p_parents: hasParents ? null : parentsForServer(parents),
      p_move: move,
      p_recharge: showFee ? recharge : null,
    });
    setConfirmBox(null);
    if (error) {
      setBusy(false);
      return setMsg({ text: isOffline(error) ? OFFLINE_SAVE : error.message, ok: false });
    }
    const r = data as CardResult;
    if (!r.ok) {
      setBusy(false);
      if (r.error === 'recharge_needed') reloadFee(); // the fee may have changed meanwhile
      if (r.error && CARD_PROBLEM_CODES.includes(r.error)) {
        setPreview(null);
        setUid(null);
        return setCardMsg(cardProblemText(r, student.full_name));
      }
      return setMsg({ text: cardProblemText(r, student.full_name), ok: false });
    }
    setDone(true);
    const removed = Number(r.tokens_removed ?? 0);
    setMsg({
      text: move
        ? `✓ Card moved to ${student.full_name}. ${prettyTokens(removed)} of their tokens were reset to 0.`
        : `✓ Card linked to ${student.full_name}.`,
      ok: true,
    });
    setTimeout(() => router.replace({ pathname: '/recharge/[id]', params: { id: student.id, card: uid } }), 1200);
  }

  if (loadError) {
    return (
      <Page>
        <Message text={loadError} />
      </Page>
    );
  }
  if (!student || hasParents === null) return <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />;

  return (
    <Page>
      <Card>
        <Text style={styles.code}>{student.student_code}</Text>
        <Text style={styles.name}>{student.full_name}</Text>
        <Text style={styles.muted}>{prettyTokens(student.balance)} tokens · no card yet</Text>
      </Card>

      {!preview ? (
        <Card title="The card">
          <View style={styles.tapBox}>
            <MaterialIcons name="contactless" size={64} color={colors.primary} />
            <Text style={styles.tapText}>Tap the card for {student.full_name} on the back of the phone</Text>
            {checking ? <ActivityIndicator color={colors.primary} /> : null}
          </View>
          {nfc === 'off' ? (
            <View style={styles.notice}>
              <Text style={styles.noticeTitle}>NFC is off</Text>
              <Button title="Turn on" onPress={openNfcSettings} />
            </View>
          ) : nfc === 'unsupported' ? (
            <View style={styles.notice}>
              <Text style={styles.noticeTitle}>This phone can't read cards</Text>
              <Text style={styles.muted}>Use a phone with NFC.</Text>
              {canSimulate ? <Text style={styles.testNote}>Test app: use the "Simulate card" button.</Text> : null}
            </View>
          ) : null}
          <Message text={cardMsg} />
        </Card>
      ) : (
        <Card>
          <View style={styles.cardRow}>
            <MaterialIcons name={needsMove ? 'swap-horiz' : 'check-circle'} size={28} color={needsMove ? colors.danger : colors.success} />
            <Text style={[styles.cardReady, { flex: 1 }]}>Card {uid}</Text>
            {!busy && !done ? (
              <Pressable
                onPress={() => {
                  setPreview(null);
                  setUid(null);
                  setMsg(null);
                }}
                hitSlop={8}>
                <Text style={styles.link}>Change card</Text>
              </Pressable>
            ) : null}
          </View>
          {needsMove ? (
            <View style={styles.warning}>
              <Text style={styles.warningText}>This card belongs to another student. Giving it here moves it:</Text>
              {(preview.resets ?? []).map((r) => (
                <Text key={r.student_id} style={styles.warningText}>
                  • {r.name} ({r.student_code}): {prettyTokens(r.balance)} tokens will be reset to 0
                  {r.loses_card ? ' and they will have no card' : ''}.
                </Text>
              ))}
            </View>
          ) : (
            <Text style={styles.muted}>A free card: {student.full_name}'s tokens stay as they are.</Text>
          )}
        </Card>
      )}

      {hasParents ? null : <ParentsForm parents={parents} onChange={setParents} editable={!busy && !done} fee={fee ?? 0} />}
      {showFee && preview ? (
        <FeeRecharge
          fee={fee!}
          parentCount={parents.length}
          balance={feeBalance}
          value={recharge}
          onChange={setRecharge}
          editable={!busy && !done}
        />
      ) : null}

      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
      <Button title="Give card" onPress={onGive} disabled={!canGive} busy={busy && !confirmBox} />

      <ResetConfirm
        visible={confirmBox !== null}
        title={confirmBox?.title ?? ''}
        lines={confirmBox?.lines ?? []}
        busy={busy}
        onConfirm={() => save(true)}
        onCancel={() => setConfirmBox(null)}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  code: { fontSize: 22, fontWeight: '700', color: colors.text },
  name: { fontSize: 16, color: colors.muted, marginTop: 2 },
  muted: { fontSize: 14, color: colors.muted, marginTop: 4 },
  tapBox: { alignItems: 'center', paddingVertical: 20, gap: 12 },
  tapText: { fontSize: 17, fontWeight: '700', color: colors.text, textAlign: 'center' },
  notice: { backgroundColor: colors.background, borderRadius: 10, padding: 12, gap: 6, marginTop: 8 },
  noticeTitle: { fontSize: 16, fontWeight: '700', color: colors.danger },
  testNote: { fontSize: 13, color: colors.muted, fontStyle: 'italic' },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 },
  cardReady: { fontSize: 17, fontWeight: '700', color: colors.text },
  link: { color: colors.primary, fontWeight: '700' },
  warning: { backgroundColor: colors.dangerBg, borderRadius: radius, padding: 12, gap: 4 },
  warningText: { fontSize: 15, fontWeight: '600', color: colors.danger },
});
