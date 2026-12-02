import { MaterialIcons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { ResetConfirm } from '@/components/ResetConfirm';
import { Button, Card, Message, Page } from '@/components/ui';
import { cardProblemText, isOffline, useNfcState, type CardResult } from '@/lib/cards';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';
import { prettyTokens, type Student } from '@/lib/types';
import { canSimulate, openNfcSettings, showCardToast } from '@/services/cardReader';
import { useCardTap } from '@/services/useCardTap';
import { isCardOnPhone } from '@/services/cardReader';
import { goHomeCardRemoved, useCardHeld } from '@/services/useCardHeld';

// Replace a lost or damaged card ("Replace card" on the student's page).
//  1. choose Lost or Damaged
//  2. tap a NEW, free card (preview_card_change checks it)
//  3. red confirm with the exact amount from a fresh preview:
//     "<name>'s x tokens will be reset to 0 and the old card will be blocked for good"
//  4. replace_card (one save: old card blocked, new card linked, tokens to 0)
const OFFLINE_SAVE = 'Could not save. Please check your internet and try again.';
const OFFLINE_CARD = 'No internet – can’t read this card now.';

type Reason = 'lost' | 'damaged';

export default function ReplaceCardScreen() {
  const { studentId } = useLocalSearchParams<{ studentId: string }>();
  const [student, setStudent] = useState<Student | null>(null);
  const [oldCard, setOldCard] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [reason, setReason] = useState<Reason | null>(null);
  const [uid, setUid] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [cardMsg, setCardMsg] = useState<string | null>(null);
  const [confirmLines, setConfirmLines] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const nfc = useNfcState();

  // The NEW card must stay on the phone from its tap until the replacement is saved
  // (correction list item 4): taken away → the action stops and the app goes back to Home.
  useCardHeld(uid, !done);

  useEffect(() => {
    (async () => {
      const [s, c] = await Promise.all([
        supabase
          .from('students')
          .select('id, student_code, full_name, balance, is_blocked, blocked_reason, created_at')
          .eq('id', studentId)
          .is('deleted_at', null)
          .maybeSingle(),
        supabase.from('student_cards').select('card_uid').eq('student_id', studentId).eq('status', 'active').maybeSingle(),
      ]);
      if (s.error || c.error) {
        const e = s.error ?? c.error;
        return setLoadError(isOffline(e) ? 'No internet. Please check your internet and try again.' : e!.message);
      }
      if (!s.data) return setLoadError("This student doesn't exist (it may have been deleted).");
      setStudent(s.data as Student);
      setOldCard(c.data?.card_uid ?? null);
    })();
  }, [studentId]);

  const runPreview = useCallback(
    async (cardUid: string): Promise<CardResult | null> => {
      const { data, error } = await supabase.rpc('preview_card_change', {
        p_student_id: studentId,
        p_uid: cardUid,
        p_action: 'replace',
      });
      if (error) {
        setCardMsg(isOffline(error) ? OFFLINE_CARD : error.message);
        return null;
      }
      return data as CardResult;
    },
    [studentId],
  );

  // A new card was tapped: check it, then show the red confirm with the exact amount.
  async function onNewCard(cardUid: string) {
    setChecking(true);
    setCardMsg(null);
    setMsg(null);
    const r = await runPreview(cardUid);
    setChecking(false);
    if (!r) return;
    if (!r.ok) return setCardMsg(cardProblemText(r, student?.full_name));
    const reset = (r.resets ?? [])[0];
    setUid(r.card_uid ?? cardUid);
    setConfirmLines([
      `${reset?.name ?? student?.full_name}'s ${prettyTokens(reset?.balance ?? student?.balance ?? 0)} tokens will be reset to 0 and the old card will be blocked for good.`,
      `Old card: ${r.old_card_uid ?? oldCard ?? '?'} (${reason === 'lost' ? 'lost' : 'damaged'}) → new card: ${r.card_uid ?? cardUid}`,
    ]);
  }

  useCardTap((tapped) => {
    if (checking || busy || done || confirmLines) return;
    if (!reason) return showCardToast('Choose Lost or Damaged first');
    onNewCard(tapped);
  });

  async function onConfirm() {
    if (!uid || !reason || !student) return;
    if (!isCardOnPhone(uid)) return goHomeCardRemoved(); // card must still be on the phone
    setBusy(true);
    const { data, error } = await supabase.rpc('replace_card', {
      p_student_id: student.id,
      p_new_uid: uid,
      p_reason: reason,
    });
    setBusy(false);
    setConfirmLines(null);
    if (error) return setMsg({ text: isOffline(error) ? OFFLINE_SAVE : error.message, ok: false });
    const r = data as CardResult;
    if (!r.ok) {
      setUid(null);
      return setCardMsg(cardProblemText(r, student.full_name));
    }
    setDone(true);
    setMsg({
      text: `✓ Card replaced. Old card ${r.old_card_uid ?? oldCard} is blocked; new card ${r.card_uid ?? uid} is linked. ${prettyTokens(
        Number(r.tokens_removed ?? 0),
      )} tokens were reset to 0.`,
      ok: true,
    });
  }

  if (loadError) {
    return (
      <Page>
        <Message text={loadError} />
      </Page>
    );
  }
  if (!student) return <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />;
  if (!oldCard && !done) {
    return (
      <Page>
        <Message text={`${student.full_name} has no card to replace. Use "Give card" on their page.`} />
      </Page>
    );
  }

  return (
    <Page>
      <Card>
        <Text style={styles.code}>{student.student_code}</Text>
        <Text style={styles.name}>{student.full_name}</Text>
        <Text style={styles.muted}>
          {prettyTokens(student.balance)} tokens · card {oldCard}
        </Text>
      </Card>

      <Card title="1. Why is the card being replaced?">
        <View style={styles.choices}>
          {(['lost', 'damaged'] as const).map((r) => (
            <Pressable
              key={r}
              disabled={busy || done}
              onPress={() => setReason(r)}
              style={[styles.choice, reason === r && styles.choiceOn]}>
              <Text style={[styles.choiceText, reason === r && styles.choiceTextOn]}>{r === 'lost' ? 'Lost' : 'Damaged'}</Text>
            </Pressable>
          ))}
        </View>
      </Card>

      {reason && !done ? (
        <Card title="2. The new card">
          <View style={styles.tapBox}>
            <MaterialIcons name="contactless" size={64} color={colors.primary} />
            <Text style={styles.tapText}>Tap the NEW card on the back of the phone</Text>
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
      ) : null}

      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
      {done ? <Button title="Back to the student" onPress={() => router.back()} /> : null}

      <ResetConfirm
        visible={confirmLines !== null}
        title="Replace card?"
        lines={confirmLines ?? []}
        busy={busy}
        onConfirm={onConfirm}
        onCancel={() => {
          setConfirmLines(null);
          setUid(null);
        }}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  code: { fontSize: 22, fontWeight: '700', color: colors.text },
  name: { fontSize: 16, color: colors.muted, marginTop: 2 },
  muted: { fontSize: 14, color: colors.muted, marginTop: 4 },
  choices: { flexDirection: 'row', gap: 10 },
  choice: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius,
    paddingVertical: 16,
    alignItems: 'center',
    backgroundColor: colors.card,
  },
  choiceOn: { borderColor: colors.primary, backgroundColor: '#eef3ff', borderWidth: 2 },
  choiceText: { fontSize: 17, fontWeight: '700', color: colors.muted },
  choiceTextOn: { color: colors.primary },
  tapBox: { alignItems: 'center', paddingVertical: 20, gap: 12 },
  tapText: { fontSize: 17, fontWeight: '700', color: colors.text, textAlign: 'center' },
  notice: { backgroundColor: colors.background, borderRadius: 10, padding: 12, gap: 6, marginTop: 8 },
  noticeTitle: { fontSize: 16, fontWeight: '700', color: colors.danger },
  testNote: { fontSize: 13, color: colors.muted, fontStyle: 'italic' },
});
