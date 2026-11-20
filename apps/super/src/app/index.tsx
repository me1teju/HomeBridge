import { MaterialIcons } from '@expo/vector-icons';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';

// Home screen of the Super app. Tiles without an href show "Coming soon".
// History is the small icon at the top; today's cash total is the line under the name.
const MENU: { title: string; note: string; href?: Href }[] = [
  { title: 'Zones', note: 'Zone IDs and PINs: add, edit, block, remove', href: '/zones' as Href },
  { title: 'Students', note: 'Find a student to recharge, edit, block, contacts', href: '/students' as Href },
  { title: 'Recharge', note: '50 / 100 / 200 tokens', href: '/recharge' as Href },
  { title: 'Kiosks', note: 'Add, assign to zones, unlock PINs, on/off', href: '/kiosks' as Href },
  { title: 'Super users', note: 'Make super users active or inactive', href: '/staff' as Href },
  { title: 'Trends', note: 'Calls and recharges over time' },
];

type TodayRow = { amount: number; recharge_reversals: { id: number } | { id: number }[] | null };

function isReverted(r: TodayRow) {
  const rev = r.recharge_reversals;
  return Array.isArray(rev) ? rev.length > 0 : rev !== null;
}

export default function HomeScreen() {
  const { staff, signOut } = useAuth();
  const [today, setToday] = useState<{ count: number; total: number } | null>(null);

  // Recharges this super user made since midnight, not undone (for counting the cash).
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
        .eq('staff_id', staff.id)
        .gte('created_at', midnight.toISOString())
        .then(({ data, error }) => {
          if (cancelled || error) return;
          const counted = ((data ?? []) as TodayRow[]).filter((r) => !isReverted(r));
          setToday({ count: counted.length, total: counted.reduce((sum, r) => sum + r.amount, 0) });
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
            Today:{' '}
            {today === null
              ? '…'
              : `₹${today.total.toLocaleString('en-IN')} · ${today.count} recharge${today.count === 1 ? '' : 's'}`}
          </Text>
        </Pressable>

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
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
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
});
