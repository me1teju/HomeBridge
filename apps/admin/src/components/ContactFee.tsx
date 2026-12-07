import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Card } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';
import { prettyTokens } from '@/lib/types';

// Parent contact fee (2026-12-07): super users switch it on/off and set the amount
// (token_settings). The server charges it in set_student_contact; the screens only show it
// and send the amount they showed (p_expected_fee), so a changed fee is refused, not charged.
// Same file in the Campus (admin) and Super apps.

export const RECHARGE_AMOUNTS = [50, 100, 200] as const;

// The fee right now: 0 = free (switched off), null = still loading.
export function useContactFee() {
  const [fee, setFee] = useState<number | null>(null);
  const reload = useCallback(async () => {
    const { data, error } = await supabase.rpc('contact_fee_now');
    setFee(error ? 0 : Number(data ?? 0));
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);
  return { fee, reload };
}

// Tokens still missing for these parents' fees (0 = enough).
export function feeNeed(fee: number, parentCount: number, balance: number) {
  return Math.max(0, fee * parentCount - balance);
}

// Add student / Give card with the fee on: the parents' fees and a recharge in the same save.
// balance = what the student will have before the fees (0 for a new student or after a card move).
export function FeeRecharge({
  fee,
  parentCount,
  balance,
  value,
  onChange,
  editable,
}: {
  fee: number;
  parentCount: number;
  balance: number;
  value: number | null;
  onChange: (amount: number | null) => void;
  editable: boolean;
}) {
  const total = fee * parentCount;
  const need = feeNeed(fee, parentCount, balance);
  const after = balance + (value ?? 0) - total;
  return (
    <Card title="Parent contact fee">
      <Text style={styles.text}>
        Each parent costs {fee} tokens: {total} tokens for {parentCount} parent{parentCount === 1 ? '' : 's'}. The
        student has {prettyTokens(balance)} tokens.
      </Text>
      <Text style={styles.pick}>
        {need > 0
          ? `Collect a recharge of at least ${prettyTokens(need)} tokens now (₹1 = 1 token):`
          : 'Their tokens cover it. You can also recharge now (optional):'}
      </Text>
      <View style={styles.amounts}>
        {RECHARGE_AMOUNTS.map((a) => {
          const enough = a >= need;
          const picked = value === a;
          return (
            <Pressable
              key={a}
              disabled={!editable || !enough}
              onPress={() => onChange(picked && need === 0 ? null : a)}
              style={[styles.amount, picked && styles.amountPicked, !enough && styles.amountOff]}>
              <Text style={[styles.amountText, picked && styles.amountTextPicked]}>{a}</Text>
              <Text style={[styles.rupees, picked && styles.amountTextPicked]}>₹{a}</Text>
            </Pressable>
          );
        })}
      </View>
      {value !== null || need === 0 ? (
        <Text style={styles.after}>
          {value ? `Collect ₹${value} in cash. ` : ''}After the fees: {prettyTokens(after)} tokens.
        </Text>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  text: { fontSize: 14, color: colors.text },
  pick: { fontSize: 14, fontWeight: '600', color: colors.muted, marginTop: 10, marginBottom: 8 },
  amounts: { flexDirection: 'row', gap: 10 },
  amount: {
    flex: 1,
    borderRadius: radius,
    borderWidth: 2,
    borderColor: colors.primary,
    paddingVertical: 12,
    alignItems: 'center',
    backgroundColor: colors.card,
  },
  amountPicked: { backgroundColor: colors.primary },
  amountOff: { opacity: 0.35 },
  amountText: { fontSize: 22, fontWeight: '800', color: colors.primary },
  amountTextPicked: { color: colors.primaryText },
  rupees: { fontSize: 12, color: colors.muted },
  after: { fontSize: 14, fontWeight: '700', color: colors.text, marginTop: 10 },
});
