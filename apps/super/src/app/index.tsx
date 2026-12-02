import { MaterialIcons } from '@expo/vector-icons';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { HomeCardTaps, NfcOffStrip, NoCardButton } from '@/components/HomeCards';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';
import { versionText } from '@/lib/version';

// Home screen of the Super app. Tiles without an href show "Coming soon".
// History is the small icon at the top; today's cash total is the line under the name.
const MENU: { title: string; note: string; href?: Href }[] = [
  { title: 'Campuses', note: 'Campus IDs and PINs: add, edit, block, remove', href: '/zones' as Href },
  { title: 'Students', note: 'Find a student to recharge, edit, block, contacts', href: '/students' as Href },
  { title: 'Kiosks', note: 'Add, assign to zones, unlock PINs, on/off', href: '/kiosks' as Href },
  { title: 'Insights', note: 'Money and kiosks: where things slow down', href: '/insights' as Href },
];

type TodayRow = { amount: number; recharge_reversals: { id: number } | { id: number }[] | null };
// From super_balance_status(): the latest balance check + unexplained changes since (app/balance-check.tsx).
type BalanceHealth = { last_check: { ran_at: string; mismatches: number } | null; unexplained_since_check: number };

function isReverted(r: TodayRow) {
  const rev = r.recharge_reversals;
  return Array.isArray(rev) ? rev.length > 0 : rev !== null;
}

export default function HomeScreen() {
  const { staff, signOut } = useAuth();
  const [today, setToday] = useState<{ count: number; total: number } | null>(null);
  const [health, setHealth] = useState<BalanceHealth | null>(null);

  // All recharges since midnight by every zone and super user, not undone (super users can read them all).
  // Reloads every time Home is shown again, e.g. after a recharge.
  useFocusEffect(
    useCallback(() => {
      if (!staff) return;
      let cancelled = false;
      const midnight = new Date();
      midnight.setHours(0, 0, 0, 0);
      supabase
        .from('recharges')
        .select('amount, recharge_reversals(id)')
        .gte('created_at', midnight.toISOString())
        .then(({ data, error }) => {
          if (cancelled || error) return;
          const counted = ((data ?? []) as TodayRow[]).filter((r) => !isReverted(r));
          setToday({ count: counted.length, total: counted.reduce((sum, r) => sum + r.amount, 0) });
        });
      supabase.rpc('super_balance_status').then(({ data, error }) => {
        if (!cancelled && !error) setHealth(data as BalanceHealth);
      });
      return () => {
        cancelled = true;
      };
    }, [staff]),
  );

  if (!staff) return null;

  const items = MENU;

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.hello}>Hello, {staff.full_name}</Text>
            <Text style={styles.role}>Super user</Text>
          </View>
          <Pressable
            style={({ pressed }) => [styles.iconButton, pressed && { opacity: 0.6 }]}
            onPress={() => router.push('/history' as Href)}
            accessibilityLabel="History">
            <MaterialIcons name="history" size={24} color={colors.primary} />
            <Text style={styles.iconLabel}>History</Text>
          </Pressable>
          <Pressable style={styles.logout} onPress={signOut}>
            <Text style={styles.logoutText}>Log out</Text>
          </Pressable>
        </View>

        <Pressable onPress={() => router.push('/history' as Href)} style={styles.today}>
          <Text style={styles.todayText}>
            Today, all campuses:{' '}
            {today === null
              ? '…'
              : `₹${today.total.toLocaleString('en-IN')} · ${today.count} recharge${today.count === 1 ? '' : 's'}`}
          </Text>
        </Pressable>

        {health ? <BalanceLine health={health} /> : null}

        {/* Cards: tap a student's card to recharge (every campus); new cards; students without one */}
        <NfcOffStrip />
        <HomeCardTaps />
        <NoCardButton />

        {items.map((item) => (
          <Pressable
            key={item.title}
            disabled={!item.href}
            onPress={() => item.href && router.push(item.href)}
            style={({ pressed }) => [styles.tile, pressed && { opacity: 0.6 }]}>
            <Text style={styles.tileTitle}>{item.title}</Text>
            <Text style={styles.tileNote}>{item.note}</Text>
            {item.href ? null : <Text style={styles.soon}>Coming soon</Text>}
          </Pressable>
        ))}
        <Text style={styles.version}>{versionText()}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

// One line: green "balances match" or a red warning. Tap → Balance check screen.
function BalanceLine({ health }: { health: BalanceHealth }) {
  const bad = (health.last_check?.mismatches ?? 0) + health.unexplained_since_check;
  const checked = health.last_check
    ? new Date(health.last_check.ran_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : null;
  return (
    <Pressable
      onPress={() => router.push('/balance-check' as Href)}
      style={({ pressed }) => [styles.balance, bad > 0 && styles.balanceBad, pressed && { opacity: 0.6 }]}
      accessibilityRole="button">
      <MaterialIcons name={bad > 0 ? 'warning' : 'verified'} size={18} color={bad > 0 ? colors.danger : colors.success} />
      <Text style={[styles.balanceText, bad > 0 && { color: colors.danger, fontWeight: '700' }]}>
        {bad > 0
          ? health.last_check && health.last_check.mismatches > 0
            ? `Balance check: ${health.last_check.mismatches} student${health.last_check.mismatches === 1 ? '' : 's'} don't match`
            : `Balance check: ${health.unexplained_since_check} unexplained change${health.unexplained_since_check === 1 ? '' : 's'}`
          : `All balances match${checked ? ` · checked ${checked}` : ''}`}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  balance: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: -6, marginBottom: 16, paddingHorizontal: 4 },
  balanceBad: {
    marginTop: -4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: colors.dangerBg,
  },
  balanceText: { flex: 1, fontSize: 13, color: colors.muted },
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, width: '100%', maxWidth: 560, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  iconButton: { alignItems: 'center', paddingHorizontal: 6, paddingVertical: 2 },
  iconLabel: { fontSize: 11, fontWeight: '600', color: colors.primary, marginTop: 1 },
  today: {
    alignSelf: 'flex-start',
    marginBottom: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  todayText: { fontSize: 14, fontWeight: '700', color: colors.text },
  hello: { fontSize: 22, fontWeight: '700', color: colors.text },
  role: {
    alignSelf: 'flex-start',
    marginTop: 6,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    fontSize: 12,
    fontWeight: '700',
    overflow: 'hidden',
    backgroundColor: '#e3ebff',
    color: colors.primary,
  },
  logout: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: colors.card,
  },
  logoutText: { color: colors.danger, fontWeight: '600' },
  tile: {
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 18,
    marginBottom: 12,
  },
  tileTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  tileNote: { fontSize: 14, color: colors.muted, marginTop: 4 },
  soon: { fontSize: 12, color: colors.muted, marginTop: 10, fontStyle: 'italic' },
  version: { fontSize: 12, color: colors.muted, textAlign: 'center', marginTop: 16 },
});
