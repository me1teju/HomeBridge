import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Badge, Button, Card, Message, Page } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { confirm } from '@/lib/confirm';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';
import { prettyTokens, type Student } from '@/lib/types';

const AMOUNTS = [50, 100, 200] as const;

type Done = { code: string; name: string; amount: number; newBalance: number };
type LogRow = { id: number; student_code: string; amount: number; new_balance: number; created_at: string };

export default function RechargeScreen() {
  const { staff } = useAuth();
  const [code, setCode] = useState('');
  const [student, setStudent] = useState<Student | null>(null);
  const [lookup, setLookup] = useState<'idle' | 'searching' | 'notfound'>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [today, setToday] = useState<LogRow[]>([]);

  // Find the student as the ID is typed (after a short pause).
  useEffect(() => {
    const id = code.trim().toUpperCase();
    setStudent(null);
    setError(null);
    if (id.length < 3) return setLookup('idle');
    setLookup('searching');
    let cancelled = false;
    const timer = setTimeout(async () => {
      const { data, error } = await supabase
        .from('students')
        .select('id, student_code, full_name, balance, is_blocked, blocked_reason, created_at')
        .eq('student_code', id)
        .is('deleted_at', null)
        .maybeSingle();
      if (cancelled) return;
      if (error) {
        setLookup('idle');
        return setError(error.message);
      }
      setStudent(data as Student | null);
      setLookup(data ? 'idle' : 'notfound');
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code]);

  // This operator's recharges since midnight (for counting cash).
  const loadToday = useCallback(async () => {
    if (!staff) return;
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const { data } = await supabase
      .from('recharges')
      .select('id, student_code, amount, new_balance, created_at')
      .eq('staff_id', staff.id)
      .gte('created_at', midnight.toISOString())
      .order('created_at', { ascending: false });
    setToday((data ?? []) as LogRow[]);
  }, [staff]);

  useFocusEffect(
    useCallback(() => {
      loadToday();
    }, [loadToday]),
  );

  async function onRecharge(amount: number) {
    if (!student || busy) return;
    const ok = await confirm(
      `Recharge ${amount} tokens?`,
      `${student.student_code} – ${student.full_name}\n` +
        `Collect ₹${amount} in cash first.\n` +
        `New balance will be ${prettyTokens(Number(student.balance) + amount)}.`,
      `Recharge ${amount}`,
    );
    if (!ok) return;

    setBusy(true);
    setError(null);
    // The server checks the amount, adds the tokens and saves the log entry.
    const { data, error } = await supabase.rpc('recharge_student', {
      p_student_code: student.student_code,
      p_amount: amount,
    });
    setBusy(false);
    if (error) return setError(error.message);

    setDone({
      code: data.student_code,
      name: student.full_name,
      amount: data.amount,
      newBalance: Number(data.new_balance),
    });
    loadToday();
  }

  function nextStudent() {
    setDone(null);
    setCode('');
  }

  const todayTotal = today.reduce((sum, r) => sum + r.amount, 0);

  return (
    <Page>
      {done ? (
        // ---- Success ----
        <Card>
          <Text style={styles.doneTick}>✓</Text>
          <Text style={styles.doneTitle}>Recharged {done.amount} tokens</Text>
          <Text style={styles.doneWho}>
            {done.code} – {done.name}
          </Text>
          <Text style={styles.doneLabel}>New balance</Text>
          <Text style={styles.doneBalance}>{prettyTokens(done.newBalance)}</Text>
          <Button title="Next student" onPress={nextStudent} />
        </Card>
      ) : (
        // ---- Find student, then pick amount ----
        <Card title="Student ID">
          <TextInput
            style={styles.codeInput}
            value={code}
            onChangeText={(t) => setCode(t.toUpperCase())}
            placeholder="Type the ID from the card"
            placeholderTextColor={colors.muted}
            autoCapitalize="characters"
            autoCorrect={false}
            autoFocus
            editable={!busy}
          />

          {lookup === 'searching' ? (
            <ActivityIndicator color={colors.primary} style={{ marginTop: 16 }} />
          ) : lookup === 'notfound' ? (
            <Message text={`No student with ID ${code.trim().toUpperCase()}.`} />
          ) : null}

          {student ? (
            <>
              <View style={styles.found}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.foundName}>{student.full_name}</Text>
                  <Text style={styles.foundCode}>{student.student_code}</Text>
                  {student.is_blocked ? (
                    <View style={{ marginTop: 6 }}>
                      <Badge text="Blocked – can't call until unblocked" tone="danger" />
                    </View>
                  ) : null}
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={styles.foundBalance}>{prettyTokens(student.balance)}</Text>
                  <Text style={styles.foundLabel}>tokens now</Text>
                </View>
              </View>

              <Text style={styles.pick}>Tap the amount (₹1 = 1 token)</Text>
              <View style={styles.amounts}>
                {AMOUNTS.map((a) => (
                  <Pressable
                    key={a}
                    disabled={busy}
                    onPress={() => onRecharge(a)}
                    style={({ pressed }) => [styles.amount, (pressed || busy) && { opacity: 0.6 }]}>
                    <Text style={styles.amountText}>{a}</Text>
                    <Text style={styles.amountRupees}>₹{a}</Text>
                  </Pressable>
                ))}
              </View>
              {busy ? <ActivityIndicator color={colors.primary} style={{ marginTop: 12 }} /> : null}
            </>
          ) : null}

          <Message text={error} />
        </Card>
      )}

      {/* ---- Today's recharges by this operator ---- */}
      <Card title="Your recharges today">
        {today.length === 0 ? (
          <Text style={styles.muted}>None yet.</Text>
        ) : (
          <>
            <Text style={styles.total}>
              {today.length} recharge{today.length === 1 ? '' : 's'} · ₹{todayTotal} cash
            </Text>
            {today.map((r) => (
              <View key={r.id} style={styles.logRow}>
                <Text style={styles.logTime}>
                  {new Date(r.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </Text>
                <Text style={styles.logCode}>{r.student_code}</Text>
                <Text style={styles.logAmount}>+{r.amount}</Text>
              </View>
            ))}
          </>
        )}
      </Card>
    </Page>
  );
}

const styles = StyleSheet.create({
  codeInput: {
    borderWidth: 2,
    borderColor: colors.primary,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 14,
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: 1,
    color: colors.text,
    backgroundColor: '#fff',
    marginTop: 8,
  },
  found: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 16,
    padding: 14,
    borderRadius: 10,
    backgroundColor: '#f0f4ff',
  },
  foundName: { fontSize: 18, fontWeight: '700', color: colors.text },
  foundCode: { fontSize: 14, color: colors.muted, marginTop: 2 },
  foundBalance: { fontSize: 30, fontWeight: '700', color: colors.primary },
  foundLabel: { fontSize: 12, color: colors.muted },
  pick: { fontSize: 14, fontWeight: '600', color: colors.muted, marginTop: 18, marginBottom: 8 },
  amounts: { flexDirection: 'row', gap: 10 },
  amount: {
    flex: 1,
    backgroundColor: colors.primary,
    borderRadius: radius,
    paddingVertical: 22,
    alignItems: 'center',
  },
  amountText: { color: colors.primaryText, fontSize: 30, fontWeight: '800' },
  amountRupees: { color: '#cfdcff', fontSize: 14, marginTop: 2 },
  doneTick: { fontSize: 48, color: colors.success, textAlign: 'center' },
  doneTitle: { fontSize: 22, fontWeight: '700', color: colors.text, textAlign: 'center' },
  doneWho: { fontSize: 15, color: colors.muted, textAlign: 'center', marginTop: 4 },
  doneLabel: { fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: 18 },
  doneBalance: { fontSize: 44, fontWeight: '800', color: colors.success, textAlign: 'center' },
  muted: { color: colors.muted },
  total: { fontSize: 15, fontWeight: '700', color: colors.text, marginBottom: 8 },
  logRow: {
    flexDirection: 'row',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  logTime: { width: 70, color: colors.muted },
  logCode: { flex: 1, fontWeight: '600', color: colors.text },
  logAmount: { fontWeight: '700', color: colors.success },
});
