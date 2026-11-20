import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Badge, Button, Card, Field, Message, Page } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';
import { prettyTokens } from '@/lib/types';

// Balance check (super users). Every student's balance must equal what the logs add up to:
// recharges − undone recharges − contact fees + refunded fees − call minutes (+ deletions and
// accepted differences). The server checks every night at 02:30 and when "Check now" is tapped
// (balance_check_run, migration 20261120175529). Any balance change made outside the app's
// approved server functions (Supabase dashboard, a script, a bug) is logged at once as
// "unexplained". A difference is cleared only by accepting it with a reason; the balance itself
// is never changed here.

type Mismatch = {
  student_id: string;
  student_code: string;
  full_name: string;
  deleted: boolean;
  balance: number;
  expected: number;
  diff: number;
  last_unexplained_at: string | null;
};
type Unexplained = {
  id: number;
  student_id: string;
  student_code: string;
  old_balance: number;
  new_balance: number;
  delta: number;
  via: string | null;
  created_at: string;
};
type BalanceStatus = {
  last_check: { id: number; ran_at: string; students_checked: number; mismatches: number; details: Mismatch[]; run_by: string } | null;
  unexplained_since_check: number;
  recent_unexplained: Unexplained[];
};
type LogRow = { id: number; reason: string; delta: number; new_balance: number; via: string | null; note: string | null; staff_name: string | null; created_at: string };

const REASON: Record<string, string> = {
  recharge: 'Recharge',
  recharge_undo: 'Recharge undone',
  contact_fee: 'Contact fee',
  contact_fee_undo: 'Contact fee refunded',
  call_minute: 'Call minute',
  student_deleted: 'Cleared (student deleted)',
  unexplained: 'UNEXPLAINED change',
  audit_start: 'Old difference (before the check started)',
  accepted: 'Difference accepted',
};

const when = (iso: string) =>
  new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const signed = (n: number) => (Number(n) > 0 ? `+${prettyTokens(n)}` : `−${prettyTokens(Math.abs(Number(n)))}`);

export default function BalanceCheckScreen() {
  const [status, setStatus] = useState<BalanceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: e } = await supabase.rpc('super_balance_status');
    setError(e ? e.message : null);
    if (!e) setStatus(data as BalanceStatus);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const runNow = async () => {
    setRunning(true);
    const { data, error: e } = await supabase.rpc('super_run_balance_check');
    setRunning(false);
    setError(e ? e.message : null);
    if (!e) setStatus(data as BalanceStatus);
  };

  if (!status && !error) return <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />;

  const last = status?.last_check ?? null;
  const problems = last?.details ?? [];
  const newUnexplained = status?.unexplained_since_check ?? 0;

  return (
    <Page>
      <Text style={styles.help}>
        Every student's balance must equal their recharges, minus undos, contact fees and call minutes. The server
        checks this every night at 2:30 am. Any balance change made outside the app (for example in the Supabase
        dashboard, or by a bug) is flagged at once.
      </Text>
      <Message text={error} />

      <Card>
        {last ? (
          <>
            <Text style={[styles.big, { color: last.mismatches > 0 ? colors.danger : colors.success }]}>
              {last.mismatches > 0
                ? `⚠ ${last.mismatches} student${last.mismatches === 1 ? '' : 's'} don't match`
                : '✓ All balances match'}
            </Text>
            <Text style={styles.small}>
              Checked {when(last.ran_at)} ({last.run_by}) · {last.students_checked} students
            </Text>
          </>
        ) : (
          <Text style={styles.small}>No check has run yet.</Text>
        )}
        {newUnexplained > 0 ? (
          <Text style={[styles.small, { color: colors.danger, fontWeight: '700', marginTop: 6 }]}>
            ⚠ {newUnexplained} unexplained change{newUnexplained === 1 ? '' : 's'} since this check. Tap "Check now".
          </Text>
        ) : null}
        <View style={{ height: 10 }} />
        <Button title="Check now" onPress={runNow} busy={running} />
      </Card>

      {problems.map((m) => (
        <Problem
          key={m.student_id}
          m={m}
          open={open === m.student_id}
          onToggle={() => setOpen(open === m.student_id ? null : m.student_id)}
          onAccepted={(s) => {
            setOpen(null);
            setStatus(s);
          }}
        />
      ))}

      {(status?.recent_unexplained ?? []).length > 0 ? (
        <Card title="Latest unexplained changes">
          <Text style={styles.small}>Balance changes not made by the app's own server functions (newest first).</Text>
          {status!.recent_unexplained.map((u) => (
            <View key={u.id} style={styles.row}>
              <Text style={styles.rowMain}>
                {u.student_code}: {prettyTokens(u.old_balance)} → {prettyTokens(u.new_balance)} ({signed(u.delta)})
              </Text>
              <Text style={styles.small}>
                {when(u.created_at)} · {u.via ?? 'unknown'}
              </Text>
            </View>
          ))}
        </Card>
      ) : null}
    </Page>
  );
}

function Problem({
  m,
  open,
  onToggle,
  onAccepted,
}: {
  m: Mismatch;
  open: boolean;
  onToggle: () => void;
  onAccepted: (s: BalanceStatus) => void;
}) {
  const [log, setLog] = useState<LogRow[] | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    onToggle();
    if (!open && !log) {
      const { data } = await supabase
        .from('balance_changes')
        .select('id, reason, delta, new_balance, via, note, staff_name, created_at')
        .eq('student_id', m.student_id)
        .order('id', { ascending: false })
        .limit(15);
      setLog((data ?? []) as LogRow[]);
    }
  };

  const accept = async () => {
    setBusy(true);
    const { data, error: e } = await supabase.rpc('super_accept_balance_difference', {
      p_student_id: m.student_id,
      p_note: note,
    });
    setBusy(false);
    setError(e ? e.message : null);
    if (!e) onAccepted(data as BalanceStatus);
  };

  return (
    <Card>
      <Pressable onPress={toggle} accessibilityRole="button">
        <View style={styles.head}>
          <Text style={styles.code} numberOfLines={1}>
            {m.student_code} · {m.full_name}
          </Text>
          {m.deleted ? <Badge text="Deleted" /> : null}
        </View>
        <Text style={styles.line}>
          Balance <Text style={styles.num}>{prettyTokens(m.balance)}</Text> · logs add up to{' '}
          <Text style={styles.num}>{prettyTokens(m.expected)}</Text>
        </Text>
        <Text style={[styles.line, { color: colors.danger, fontWeight: '700' }]}>Difference {signed(m.diff)} tokens</Text>
        {m.last_unexplained_at ? (
          <Text style={styles.small}>Last unexplained change: {when(m.last_unexplained_at)}</Text>
        ) : null}
        <Text style={styles.more}>{open ? 'Hide' : 'Show the balance log and accept'}</Text>
      </Pressable>

      {open ? (
        <View style={{ marginTop: 8 }}>
          {log === null ? <ActivityIndicator color={colors.primary} /> : null}
          {(log ?? []).map((l) => (
            <View key={l.id} style={styles.row}>
              <Text style={[styles.rowMain, l.reason === 'unexplained' && { color: colors.danger, fontWeight: '700' }]}>
                {REASON[l.reason] ?? l.reason} {signed(l.delta)} → {prettyTokens(l.new_balance)}
              </Text>
              <Text style={styles.small}>
                {when(l.created_at)}
                {l.reason === 'unexplained' && l.via ? ` · ${l.via}` : ''}
                {l.staff_name ? ` · by ${l.staff_name}` : ''}
                {l.note ? ` · "${l.note}"` : ''}
              </Text>
            </View>
          ))}
          <Text style={[styles.small, { marginTop: 10 }]}>
            Find out what happened first. Accepting records your reason and clears the warning; it does NOT change the
            balance.
          </Text>
          <Field label="Reason" value={note} onChangeText={setNote} placeholder="e.g. Set by hand while testing" />
          <Message text={error} />
          <View style={{ height: 8 }} />
          <Button title="Accept this difference" variant="secondary" onPress={accept} busy={busy} disabled={note.trim().length < 5} />
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  help: { fontSize: 14, color: colors.muted, marginBottom: 12 },
  big: { fontSize: 20, fontWeight: '700' },
  small: { fontSize: 12, color: colors.muted, marginTop: 2 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  code: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.text },
  line: { fontSize: 14, color: colors.text, marginTop: 4 },
  num: { fontWeight: '700' },
  more: { fontSize: 13, color: colors.primary, fontWeight: '600', marginTop: 8 },
  row: { paddingVertical: 6, borderTopWidth: 1, borderTopColor: colors.border, marginTop: 6 },
  rowMain: { fontSize: 14, color: colors.text },
});
