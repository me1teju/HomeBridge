import { MaterialIcons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Badge, Button, Card, Message } from '@/components/ui';
import { isOffline, type CardResult } from '@/lib/cards';
import { confirm } from '@/lib/confirm';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';
import { showCardToast } from '@/services/cardReader';
import { useCardTap } from '@/services/useCardTap';

// The "Card" section on a student's page (roll numbers, 2026-12-17).
// One card = one student for good: there is no Give card, Replace card or Remove card.
//  * card in use: its number, the date it was linked, and "Block card" (lost or damaged).
//    Blocking stops kiosk login and recharges at once and ends a call in progress; tokens stay.
//  * blocked: when and why; super users (canUnblock) can unblock it.
//  * no card (only students added before roll numbers): just says so.
// A lost or damaged card is never replaced: the student is added again with a new card.
// Same file in the Campus (admin) and Super apps; only the Super app passes canUnblock.
type StudentCard = {
  card_uid: string;
  status: 'active' | 'blocked';
  assigned_at: string | null;
  blocked_at: string | null;
  blocked_reason: 'lost' | 'damaged' | null;
};

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

export function StudentCardSection({
  studentId,
  rollNumber,
  name,
  canUnblock = false,
}: {
  studentId: string;
  rollNumber: string;
  name: string;
  canUnblock?: boolean;
}) {
  const [card, setCard] = useState<StudentCard | null | undefined>(undefined); // undefined = loading
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [choosing, setChoosing] = useState(false); // showing Lost / Damaged
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    // The card in use, else the latest blocked one.
    const { data, error } = await supabase
      .from('student_cards')
      .select('card_uid, status, assigned_at, blocked_at, blocked_reason')
      .eq('student_id', studentId)
      .order('status') // 'active' before 'blocked'
      .order('blocked_at', { ascending: false, nullsFirst: true })
      .limit(1)
      .maybeSingle();
    if (error) return setMsg({ text: isOffline(error) ? 'No internet: can’t show the card now.' : error.message, ok: false });
    setCard((data as StudentCard | null) ?? null);
  }, [studentId]);

  // Reload whenever the page is shown again.
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  useCardTap(() => showCardToast('To add a new student with this card, go back to Home and tap it there'));

  async function onBlock(reason: 'lost' | 'damaged') {
    const ok = await confirm(
      `Block ${name}'s card?`,
      `The card (${reason}) stops working at once: no kiosk login and no recharges. If someone is using it on a ` +
        `call or at a kiosk right now, that ends. ${rollNumber}'s tokens and parents stay as they are.`,
      'Block card',
    );
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    const { data, error } = await supabase.rpc('block_card', { p_roll_number: rollNumber, p_reason: reason });
    setBusy(false);
    setChoosing(false);
    if (error) return setMsg({ text: isOffline(error) ? 'No internet. Please try again.' : error.message, ok: false });
    const r = data as CardResult;
    if (!r.ok) return setMsg({ text: r.message ?? 'Could not block the card.', ok: false });
    setMsg({ text: 'Card blocked.', ok: true });
    load();
  }

  async function onUnblock() {
    const ok = await confirm(`Unblock ${name}'s card?`, 'The card works again at kiosks and for recharges.', 'Unblock');
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    const { data, error } = await supabase.rpc('unblock_card', { p_roll_number: rollNumber });
    setBusy(false);
    if (error) return setMsg({ text: isOffline(error) ? 'No internet. Please try again.' : error.message, ok: false });
    const r = data as CardResult;
    if (!r.ok) return setMsg({ text: r.message ?? 'Could not unblock the card.', ok: false });
    setMsg({ text: 'Card unblocked.', ok: true });
    load();
  }

  return (
    <Card title="Card">
      {card === undefined ? (
        <Text style={styles.muted}>…</Text>
      ) : card === null ? (
        <Text style={styles.muted}>No card. (Students are now added with their card: use Add student.)</Text>
      ) : (
        <>
          <View style={styles.row}>
            <MaterialIcons name="contactless" size={26} color={card.status === 'active' ? colors.primary : colors.danger} />
            <View style={{ flex: 1 }}>
              <Text style={styles.uid}>{card.card_uid}</Text>
              {card.status === 'blocked' && card.blocked_at ? (
                <Text style={styles.muted}>
                  Blocked on {day(card.blocked_at)}
                  {card.blocked_reason ? ` (${card.blocked_reason})` : ''}
                </Text>
              ) : card.assigned_at ? (
                <Text style={styles.muted}>Linked on {day(card.assigned_at)}</Text>
              ) : null}
            </View>
            {card.status === 'blocked' ? <Badge text="Blocked" tone="danger" /> : null}
          </View>

          {card.status === 'active' ? (
            choosing ? (
              <View style={styles.choose}>
                <Text style={styles.chooseTitle}>Why block it?</Text>
                <Button title="Lost" variant="danger" onPress={() => onBlock('lost')} busy={busy} disabled={busy} />
                <Button title="Damaged" variant="danger" onPress={() => onBlock('damaged')} disabled={busy} />
                <Button title="Cancel" variant="secondary" onPress={() => setChoosing(false)} disabled={busy} />
              </View>
            ) : (
              <Button title="Block card (lost or damaged)" variant="secondary" onPress={() => setChoosing(true)} />
            )
          ) : canUnblock ? (
            <Button title="Unblock card" variant="secondary" onPress={onUnblock} busy={busy} />
          ) : (
            <Text style={styles.muted}>Only a super user can unblock it.</Text>
          )}
          <Text style={styles.hint}>A new card means a new student: add them again with Add student.</Text>
        </>
      )}
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 },
  uid: { fontSize: 18, fontWeight: '700', color: colors.text, letterSpacing: 1 },
  muted: { fontSize: 14, color: colors.muted },
  hint: { fontSize: 13, color: colors.muted, marginTop: 8 },
  choose: { gap: 6, marginTop: 4 },
  chooseTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
});
