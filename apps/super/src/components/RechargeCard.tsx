import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Card, Message } from '@/components/ui';
import { confirm } from '@/lib/confirm';
import { sayRecharge } from '@/lib/speak';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';
import { prettyTokens, type Student } from '@/lib/types';
import { isCardOnPhone } from '@/services/cardReader';
import { goHomeCardRemoved } from '@/services/useCardHeld';

// Recharge card: 50 / 100 / 200 buttons, and this student's recent recharges with an Undo
// button while the 15-minute window is open.
// A recharge needs the student's card (cards, 2026-12-02): the buttons only work when the
// card was tapped (`cardUid`, from Home's card tap → Recharge screen). The server checks it
// is this student's active card (campus_recharge_by_card → recharge_student_by_card). Without a card (e.g. the student
// page opened by search) the buttons are off; Undo still works.

const AMOUNTS = [50, 100, 200] as const;

const UNDO_MINUTES = 15; // must match the server rule in revert_recharge()

type Reversal = { id: number };
type RecentRow = {
  id: number;
  amount: number;
  new_balance: number;
  created_at: string;
  staff_name: string | null;
  // one-to-one link: an object (or null), but accept a list just in case
  recharge_reversals: Reversal | Reversal[] | null;
};

function isReverted(r: RecentRow) {
  const rev = r.recharge_reversals;
  return Array.isArray(rev) ? rev.length > 0 : rev !== null;
}

function canStillUndo(createdAt: string, now: number) {
  return now - new Date(createdAt).getTime() < UNDO_MINUTES * 60 * 1000;
}

function timeOf(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function RechargeCard({
  student,
  onChanged,
  cardUid,
}: {
  student: Student;
  onChanged: () => void;
  cardUid?: string | null; // the student's card, tapped just now; without it no recharge
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [recent, setRecent] = useState<RecentRow[]>([]);
  const [undoing, setUndoing] = useState<number | null>(null); // recharge id being undone
  const [now, setNow] = useState(Date.now());

  // Re-check every 20 s so "Undo" buttons disappear once 15 minutes pass.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(t);
  }, []);

  // This student's recharges from the last 15 minutes (the ones that may still be undone).
  // A zone gets back only its own recharges (the database decides this).
  const loadRecent = useCallback(async () => {
    const since = new Date(Date.now() - UNDO_MINUTES * 60 * 1000).toISOString();
    const { data } = await supabase
      .from('recharges')
      .select('id, amount, new_balance, created_at, staff_name, recharge_reversals(id)')
      .eq('student_id', student.id)
      .gte('created_at', since)
      .order('created_at', { ascending: false });
    setRecent((data ?? []) as RecentRow[]);
  }, [student.id]);

  useEffect(() => {
    loadRecent();
  }, [loadRecent]);

  async function onRecharge(amount: number) {
    if (busy || !cardUid) return;
    const ok = await confirm(
      `Recharge ${amount} tokens?`,
      `${student.student_code} – ${student.full_name}\n` +
        `Collect ₹${amount} in cash first.\n` +
        `New balance will be ${prettyTokens(Number(student.balance) + amount)}.`,
      `Recharge ${amount}`,
    );
    if (!ok) return;
    // The card must still be on the phone (correction list item 4).
    if (!isCardOnPhone(cardUid)) return goHomeCardRemoved();

    setBusy(true);
    setMsg(null);
    // The server checks the card is this student's, checks the amount and the campus's daily
    // limit, adds the tokens and saves the log entry. At the daily limit it answers ok: false
    // (instead of an error) so the alert for super users is kept (campus_recharge_by_card).
    const { data, error } = await supabase.rpc('campus_recharge_by_card', {
      p_student_id: student.id,
      p_uid: cardUid,
      p_amount: amount,
    });
    setBusy(false);
    if (error) return setMsg({ text: error.message, ok: false });
    const res = data as { ok: boolean; message?: string; recharge?: { amount: number; new_balance: number } };
    if (!res.ok || !res.recharge) return setMsg({ text: res.message ?? 'Recharge refused.', ok: false });

    setMsg({
      text: `✓ Recharged ${res.recharge.amount} tokens. New balance: ${prettyTokens(Number(res.recharge.new_balance))}.`,
      ok: true,
    });
    sayRecharge(res.recharge.amount, Number(res.recharge.new_balance)); // spoken too (owner 2026-12-07)
    loadRecent();
    onChanged(); // reload the page, so the big balance at the top updates
  }

  // Undo a recharge (server checks: own recharge or super user, within 15 min, tokens unspent).
  async function onUndo(r: RecentRow) {
    const ok = await confirm(
      `Undo recharge of ${r.amount}?`,
      `${student.student_code} will lose ${r.amount} tokens.\nGive ₹${r.amount} back to the student.`,
      'Undo',
    );
    if (!ok) return;
    setUndoing(r.id);
    setMsg(null);
    const { error } = await supabase.rpc('revert_recharge', { p_recharge_id: r.id });
    setUndoing(null);
    if (error) return setMsg({ text: error.message, ok: false });
    setMsg({ text: `Recharge of ${r.amount} undone.`, ok: true });
    loadRecent();
    onChanged();
  }

  const undoable = recent.filter((r) => canStillUndo(r.created_at, now));

  return (
    <Card title="Recharge">
      <Text style={styles.pick}>
        {cardUid ? 'Tap the amount (₹1 = 1 token)' : 'To recharge, tap the student’s card on the Home screen.'}
      </Text>
      <View style={styles.amounts}>
        {AMOUNTS.map((a) => (
          <Pressable
            key={a}
            disabled={!cardUid || busy || undoing !== null}
            onPress={() => onRecharge(a)}
            style={({ pressed }) => [styles.amount, (pressed || busy || !cardUid) && { opacity: cardUid ? 0.6 : 0.35 }]}>
            <Text style={styles.amountText}>{a}</Text>
            <Text style={styles.amountRupees}>₹{a}</Text>
          </Pressable>
        ))}
      </View>
      {busy ? <ActivityIndicator color={colors.primary} style={{ marginTop: 12 }} /> : null}
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}

      {undoable.length > 0 ? (
        <View style={{ marginTop: 14 }}>
          <Text style={styles.recentTitle}>Recent recharges (can be undone for {UNDO_MINUTES} minutes)</Text>
          {undoable.map((r) => {
            const reverted = isReverted(r);
            return (
              <View key={r.id} style={styles.row}>
                <Text style={[styles.rowTime, reverted && styles.struck]}>{timeOf(r.created_at)}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.rowAmount, reverted && styles.struck]}>+{r.amount}</Text>
                  {r.staff_name ? <Text style={styles.rowBy}>by {r.staff_name}</Text> : null}
                </View>
                {reverted ? (
                  <Text style={styles.undone}>Undone</Text>
                ) : (
                  <Pressable
                    disabled={undoing !== null || busy}
                    onPress={() => onUndo(r)}
                    style={styles.undo}>
                    {undoing === r.id ? (
                      <ActivityIndicator size="small" color={colors.danger} />
                    ) : (
                      <Text style={styles.undoText}>Undo</Text>
                    )}
                  </Pressable>
                )}
              </View>
            );
          })}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  pick: { fontSize: 14, fontWeight: '600', color: colors.muted, marginBottom: 8 },
  amounts: { flexDirection: 'row', gap: 10 },
  amount: {
    flex: 1,
    backgroundColor: colors.primary,
    borderRadius: radius,
    paddingVertical: 18,
    alignItems: 'center',
  },
  amountText: { color: colors.primaryText, fontSize: 26, fontWeight: '800' },
  amountRupees: { color: '#cfdcff', fontSize: 13, marginTop: 2 },
  recentTitle: { fontSize: 13, fontWeight: '600', color: colors.muted, marginBottom: 4 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  rowTime: { width: 70, color: colors.muted },
  rowAmount: { fontWeight: '700', color: colors.success },
  rowBy: { fontSize: 12, color: colors.muted, marginTop: 1 },
  struck: { textDecorationLine: 'line-through', color: colors.muted },
  undone: { color: colors.muted, fontWeight: '600', fontSize: 13 },
  undo: {
    paddingHorizontal: 10,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#f3c4c4',
    backgroundColor: colors.dangerBg,
    minWidth: 52,
    alignItems: 'center',
  },
  undoText: { color: colors.danger, fontWeight: '700', fontSize: 13 },
});
