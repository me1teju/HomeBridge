import { router, type Href } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/lib/auth';
import { colors, radius } from '@/lib/theme';

// Home screen after login. Operators and super users see the same menu.
// Tiles without an href are still "coming soon". Super-user-only tiles
// (trends and analysis) will be added later with superUserOnly: true.
const MENU: { title: string; note: string; superUserOnly?: boolean; href?: Href }[] = [
  { title: 'Students', note: 'Add, edit, block, contacts', href: '/students' as Href },
  { title: 'Recharge', note: '50 / 100 / 200 tokens', href: '/recharge' as Href },
  { title: 'History', note: 'Recharges and calls', href: '/history' as Href },
  { title: 'Kiosks', note: 'Active and inactive devices', href: '/kiosks' as Href },
  { title: 'Staff', note: 'Make operators active or inactive', superUserOnly: true, href: '/staff' as Href },
];

export default function HomeScreen() {
  const { staff, signOut } = useAuth();
  if (!staff) return null;

  const isSuper = staff.role === 'super_user';
  const items = MENU.filter((m) => isSuper || !m.superUserOnly);

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.hello}>Hello, {staff.full_name}</Text>
            <Text style={[styles.role, isSuper ? styles.roleAdmin : styles.roleOperator]}>
              {isSuper ? 'Super user' : 'Operator'}
            </Text>
          </View>
          <Pressable style={styles.logout} onPress={signOut}>
            <Text style={styles.logoutText}>Log out</Text>
          </Pressable>
        </View>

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
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 20 },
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
  },
  roleAdmin: { backgroundColor: '#e3ebff', color: colors.primary },
  roleOperator: { backgroundColor: '#e6f6ec', color: colors.success },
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
