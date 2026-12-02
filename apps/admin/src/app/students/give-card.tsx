import { MaterialIcons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { ParentsForm } from '@/components/ParentsForm';
import { Button, Card, Message, Page } from '@/components/ui';
import {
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
import { canSimulate, openNfcSettings } from '@/services/cardReader';
import { useCardTap } from '@/services/useCardTap';

// Give a card to a student who has none (from the "No card yet" list).
// The card comes from Home (?card=<UID>) or is tapped here. preview_card_change shows
// what will happen first; a card that belongs to someone else is MOVED, and then both
// students' tokens become 0 (red confirm). A student with no parent contacts gets 1–3
// here, saved free with the card. One save: assign_card.
export default function GiveCardScreen() {
  const { studentId, card } = useLocalSearchParams<{ studentId: string; card?: string }>();
  const [student, setStudent] = useState<Student | null>(null);
  const [hasParents, setHasParents] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [uid, setUid] = useState<string | null>(card ?? null);
  const [preview, setPreview] = useState<CardResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [cardMsg, setCardMsg] = useState<string | null>(null);

  const [parents, setParents] = useState<ParentInput[]>([{ name: '', phone: '' }]);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const nfc = useNfcState();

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
  const check = useCallback(
    async (cardUid: string) => {
      setChecking(true);
      setCardMsg(null);
      setPreview(null);
      const { data, error } = await supabase.rpc('preview_card_change', {
        p_student_id: studentId,
        p_uid: cardUid,
        p_action: 'give',
      });
      setChecking(false);
      if (error) {
        setUid(null);
        return setCardMsg(isOffline(error) ? 'No internet – can’t read this card now.' : error.message);
      }
      const r = data as CardResult;
      if (!r.ok) {
        setUid(null);
        return setCardMsg(r.message ?? 'This card can’t be used. Use another card.');
      }
      setUid(r.card_uid ?? cardUid);
      setPreview(r);
    },
    [studentId],
  );

  useEffect(() => {
    if (card) check(card);
  }, [card, check]);

  // No card yet (or the last one couldn't be used): a tap here picks the card.
  useCardTap((tapped) => {
    if (!checking && !busy && !done && !preview) check(tapped);
  });

  const needsMove = preview?.needs_move === true;
  const canGive = !!preview && !busy && !done && (hasParents === true || (hasParents === false && parentsValid(parents)));

  async function onGive() {
    if (!canGive || !uid || !student) return;
    setBusy(true);
    setMsg(null);
    const { data, error } = await supabase.rpc('assign_card', {
      p_student_id: student.id,
      p_uid: uid,
      p_parents: hasParents ? null : parentsForServer(parents),
      p_move: needsMove,
    });
    if (error) {
      setBusy(false);
      return setMsg({ text: isOffline(error) ? 'Could not save. Please check your internet and try again.' : error.message, ok: false });
    }
    const r = data as CardResult;
    if (!r.ok) {
      setBusy(false);
      // Card problems (taken meanwhile, blocked…): ask for the card again.
      if (r.error && ['card_in_use', 'card_blocked', 'other_zone', 'invalid_card', 'student_on_call'].includes(r.error)) {
        setPreview(null);
        setUid(null);
        return setCardMsg(r.message ?? 'Please use another card.');
      }
      return setMsg({ text: r.message ?? 'Could not save.', ok: false });
    }
    setDone(true);
    setMsg({ text: `✓ Card linked to ${student.full_name}.`, ok: true });
    setTimeout(() => router.replace({ pathname: '/recharge/[id]', params: { id: student.id } }), 900);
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
            <MaterialIcons name="check-circle" size={28} color={needsMove ? colors.danger : colors.success} />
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
            <Text style={styles.muted}>A new card: {student.full_name}'s tokens stay as they are.</Text>
          )}
        </Card>
      )}

      {hasParents ? null : <ParentsForm parents={parents} onChange={setParents} editable={!busy && !done} />}

      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
      <Button
        title={needsMove ? 'Reset tokens and give card' : 'Give card'}
        variant={needsMove ? 'danger' : 'primary'}
        onPress={onGive}
        disabled={!canGive}
        busy={busy}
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
