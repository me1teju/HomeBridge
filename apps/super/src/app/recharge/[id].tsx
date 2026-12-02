import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { RechargeCard } from '@/components/RechargeCard';
import { Badge, Button, Card, Message, Page } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';
import { prettyTokens, type Student } from '@/lib/types';
import { useCardHeld } from '@/services/useCardHeld';

// Recharge, opened by tapping a student's card on Home (or right after Give card).
// The tapped card (?card=<UID>) is what allows the recharge: RechargeCard sends it to
// recharge_student_by_card, which checks it is this student's active card. The amount is
// still chosen and confirmed as before, with the same 15-minute undo.
export default function CardRechargeScreen() {
  const { id, card } = useLocalSearchParams<{ id: string; card?: string }>(); // card = the tapped card
  // The card must stay on the phone; taken away → back to Home (correction list item 4).
  useCardHeld(card ?? null);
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

      <RechargeCard student={student} onChanged={load} cardUid={card ?? null} />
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
