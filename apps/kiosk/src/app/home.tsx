import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSession, type Contact } from '@/lib/session';
import { colors, radius } from '@/lib/theme';

const LOW_BALANCE = 20; // same warning level as during calls

// Balances can be x.5 (audio costs 1.5 tokens a minute).
function prettyTokens(n: number | string) {
  const v = Number(n);
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

// After login: balance, the 3 contacts, notifications, logout.
export default function HomeScreen() {
  const { session, logout } = useSession();
  if (!session) return null;
  const { student, contacts, notifications } = session;
  const balance = Number(student.balance);

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        {/* Who is logged in + logout */}
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.hello}>Hello, {student.name}</Text>
            <Text style={styles.code}>{student.code}</Text>
          </View>
          <Pressable onPress={() => logout()} style={styles.logout}>
            <Text style={styles.logoutText}>Log out</Text>
          </Pressable>
        </View>

        {/* Balance */}
        <View style={[styles.balanceCard, balance < LOW_BALANCE && styles.balanceLow]}>
          <Text style={styles.balanceLabel}>Your balance</Text>
          <Text style={[styles.balance, balance < LOW_BALANCE && { color: colors.danger }]}>
            {prettyTokens(balance)} <Text style={styles.tokens}>tokens</Text>
          </Text>
          <Text style={styles.rates}>Video call: 2 tokens/min · Audio call: 1.5 tokens/min</Text>
          {balance < LOW_BALANCE ? (
            <Text style={styles.lowText}>Balance is low. Please recharge with the operator.</Text>
          ) : null}
        </View>

        {/* Notifications */}
        <Pressable
          onPress={() => router.push('/notifications')}
          style={({ pressed }) => [styles.notices, notifications.length > 0 && styles.noticesNew, pressed && { opacity: 0.7 }]}>
          <Text style={[styles.noticesText, notifications.length > 0 && { color: colors.primaryText }]}>
            {notifications.length > 0
              ? `🔔 ${notifications.length} message${notifications.length === 1 ? '' : 's'} from your family`
              : '🔔 No messages'}
          </Text>
        </Pressable>

        {/* Contacts */}
        <Text style={styles.section}>Your family</Text>
        {([1, 2, 3] as const).map((slot) => (
          <ContactCard key={slot} slot={slot} contact={contacts.find((c) => c.slot === slot)} />
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

function ContactCard({ slot, contact }: { slot: 1 | 2 | 3; contact?: Contact }) {
  if (!contact) {
    return (
      <View style={[styles.contact, styles.contactEmpty]}>
        <Text style={styles.contactSlot}>Contact {slot}</Text>
        <Text style={styles.emptyText}>Not added. Ask the operator to add a family member.</Text>
      </View>
    );
  }
  return (
    <View style={styles.contact}>
      <View style={styles.avatar}>
        <Text style={styles.avatarText}>{contact.name.slice(0, 1).toUpperCase()}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.contactSlot}>Contact {slot}</Text>
        <Text style={styles.contactName}>{contact.name}</Text>
      </View>
      {/* Call buttons come in Phase 5 */}
      <Text style={styles.soon}>Calling{'\n'}coming soon</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, width: '100%', maxWidth: 640, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 16 },
  hello: { fontSize: 26, fontWeight: '800', color: colors.text },
  code: { fontSize: 15, color: colors.muted, marginTop: 2 },
  logout: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 18,
    paddingVertical: 12,
    backgroundColor: colors.card,
  },
  logoutText: { color: colors.danger, fontWeight: '700', fontSize: 16 },
  balanceCard: {
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 20,
  },
  balanceLow: { borderColor: '#f3c4c4', backgroundColor: colors.dangerBg },
  balanceLabel: { fontSize: 15, color: colors.muted, fontWeight: '600' },
  balance: { fontSize: 48, fontWeight: '800', color: colors.primary, marginTop: 2 },
  tokens: { fontSize: 20, fontWeight: '600', color: colors.muted },
  rates: { fontSize: 13, color: colors.muted, marginTop: 4 },
  lowText: { fontSize: 15, color: colors.danger, fontWeight: '700', marginTop: 10 },
  notices: {
    marginTop: 14,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    padding: 16,
  },
  noticesNew: { backgroundColor: colors.primary, borderColor: colors.primary },
  noticesText: { fontSize: 17, fontWeight: '700', color: colors.muted },
  section: { fontSize: 18, fontWeight: '800', color: colors.text, marginTop: 24, marginBottom: 10 },
  contact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    marginBottom: 10,
  },
  contactEmpty: { flexDirection: 'column', alignItems: 'flex-start', gap: 4, backgroundColor: '#f8f9fb' },
  avatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: '#e3ebff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 22, fontWeight: '800', color: colors.primary },
  contactSlot: { fontSize: 13, color: colors.muted, fontWeight: '600' },
  contactName: { fontSize: 20, fontWeight: '800', color: colors.text, marginTop: 2 },
  emptyText: { fontSize: 15, color: colors.muted },
  soon: { fontSize: 12, color: colors.muted, textAlign: 'right', fontStyle: 'italic' },
});
