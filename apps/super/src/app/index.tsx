import { router, type Href } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/lib/auth';
import { colors, radius } from '@/lib/theme';

// Home screen of the Super app. Tiles without an href show "Coming soon".
const MENU: { title: string; note: string; href?: Href }[] = [
  { title: 'Zones', note: 'Zone IDs and PINs: add, edit, block, remove', href: '/zones' as Href },
  { title: 'Students', note: 'Add, edit, block, contacts', href: '/students' as Href },
  { title: 'Recharge', note: '50 / 100 / 200 tokens', href: '/recharge' as Href },
  { title: 'History', note: 'Recharges and calls', href: '/history' as Href },
  { title: 'Kiosks', note: 'Add, assign to zones, unlock PINs, on/off', href: '/kiosks' as Href },
  { title: 'Super users', note: 'Make super users active or inactive', href: '/staff' as Href },
  { title: 'Trends', note: 'Calls and recharges over time' },
];

export default function HomeScreen() {
  const { staff, signOut } = useAuth();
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
