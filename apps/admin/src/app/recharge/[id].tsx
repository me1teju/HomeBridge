import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { RechargeCard } from '@/components/RechargeCard';
import { Badge, Button, Card, Message, Page } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';
import { prettyTokens, type Student } from '@/lib/types';

// Recharge, opened by tapping a student's card on Home.
// The card only picks the student: the amount is still chosen and confirmed as on the
// student's page (same RechargeCard: recharge_student, 15-minute undo).
export default function CardRechargeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [student, setStudent] = useState<Student | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('students')
      .select('id, student_code, full_name, balance, is_blocked, blocked_reason, created_at')
      .eq('id', id)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) return setError(error.message);
    if (!data) return setError("This student doesn't exist (it may have been deleted).");
    setError(null);
    setStudent(data as Student);
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  if (!student) {
    return (
      <Page>
        {error ? <Message text={error} /> : <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />}
      </Page>
    );
  }

  return (
    <Page>
      <Stack.Screen options={{ title: 'Recharge' }} />
      <Card>
        <View style={styles.top}>
          <Badge text="Card" tone="success" />
          {student.is_blocked ? <Badge text="Blocked" tone="danger" /> : null}
        </View>
        <Text style={styles.name}>{student.full_name}</Text>
        <Text style={styles.code}>{student.student_code}</Text>
        <Text style={styles.balance}>{prettyTokens(student.balance)}</Text>
        <Text style={styles.balanceLabel}>tokens</Text>
        <Button
          title="Edit parents"
          variant="secondary"
          onPress={() => router.push({ pathname: '/students/[id]', params: { id: student.id } })}
        />
      </Card>

      <RechargeCard student={student} onChanged={load} />
    </Page>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  name: { fontSize: 26, fontWeight: '800', color: colors.text },
  code: { fontSize: 18, fontWeight: '600', color: colors.muted, marginTop: 2 },
  balance: { fontSize: 44, fontWeight: '800', color: colors.primary, marginTop: 12 },
  balanceLabel: { fontSize: 14, color: colors.muted },
});
