import { MaterialIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { type ComponentProps } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usePanelMenu } from '@/lib/panelKeys';
import { useSession, type Contact, type Prices } from '@/lib/session';
import { colors, radius } from '@/lib/theme';

const LOW_BALANCE = 20; // same warning level as during calls

// Balances can be x.5 (prices like 2.5 tokens a minute).
// Prices come from the server with the student's data (set by super users, refreshed every 15 s);
// the server checks them again when a call starts, and the price is fixed for that call.
const FALLBACK_PRICES: Prices = { video: 2.5, audio: 2, free: false }; // only if the server sends none

// "Video call: 2.5 tokens/min · Audio call: free"
function priceLine(p: Prices) {
  const video = Number(p.video);
  const audio = Number(p.audio);
  if (p.free || (video === 0 && audio === 0)) return 'Calls are free right now';
  const one = (label: string, n: number) => `${label}: ${n === 0 ? 'free' : `${prettyTokens(n)} tokens/min`}`;
  return `${one('Video call', video)} · ${one('Audio call', audio)}`;
}

// "+919876543210" → "98765 43210"
function prettyPhone(phone: string) {
  const d = phone.replace(/^\+91/, '');
  return d.length === 10 ? `${d.slice(0, 5)} ${d.slice(5)}` : phone;
}

function prettyTokens(n: number | string) {
  const v = Number(n);
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

// After login: balance, the contacts that have been added (up to 5), notifications, logout.
export default function HomeScreen() {
  const { session, logout } = useSession();

  // Pi front panel: what UP / DOWN move through, top to bottom.
  const items: { id: string; press: () => void }[] = [];
  if (session) {
    const p = session.prices ?? FALLBACK_PRICES;
    for (const c of [...session.contacts].sort((a, b) => a.slot - b.slot)) {
      for (const type of ['video', 'audio'] as const) {
        if (Number(session.student.balance) < Number(p[type])) continue;
        items.push({ id: `${type}-${c.slot}`, press: () => startCall(c.slot, type) });
      }
    }
    // After the calls, so the highlight starts on a call and a first OK never logs out.
    items.push({ id: 'notices', press: () => router.push('/notifications') });
    items.push({ id: 'logout', press: () => logout() });
  }
  const focus = usePanelMenu(items);

  if (!session) return null;
  const { student, contacts } = session;
  const unread = Number(session.unread ?? 0); // only new messages count on this screen
  const balance = Number(student.balance);
  const prices = session.prices ?? FALLBACK_PRICES;
  // No "balance is low" warning while calls are free (nothing to pay).
  const free = prices.free || (Number(prices.video) === 0 && Number(prices.audio) === 0);
  const low = balance < LOW_BALANCE && !free;

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        {/* Who is logged in + logout */}
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.hello}>Hello, {student.name}</Text>
            <Text style={styles.code}>ID: {student.code}</Text>
          </View>
          <Pressable ref={focus('logout').ref} onPress={() => logout()} style={[styles.logout, focus('logout').style]}>
            <Text style={styles.logoutText}>Log out</Text>
          </Pressable>
        </View>

        {/* Balance */}
        <View style={[styles.balanceCard, low && styles.balanceLow]}>
          <Text style={styles.balanceLabel}>Your balance</Text>
          <Text style={[styles.balance, low && { color: colors.danger }]}>
            {prettyTokens(balance)} <Text style={styles.tokens}>tokens</Text>
          </Text>
          <Text style={styles.rates}>{priceLine(prices)}</Text>
          {low ? (
            <Text style={styles.lowText}>Balance is low. Please recharge with the operator.</Text>
          ) : null}
        </View>

        {/* Notifications */}
        <Pressable
          ref={focus('notices').ref}
          onPress={() => router.push('/notifications')}
          style={({ pressed }) => [
            styles.notices,
            unread > 0 && styles.noticesNew,
            focus('notices').style,
            pressed && { opacity: 0.7 },
          ]}>
          <MaterialIcons
            name={unread > 0 ? 'notifications-active' : 'notifications-none'}
            size={24}
            color={unread > 0 ? colors.primaryText : colors.muted}
          />
          <Text style={[styles.noticesText, unread > 0 && { color: colors.primaryText }]}>
            {unread > 0 ? `${unread} new message${unread === 1 ? '' : 's'}` : 'No new messages'}
          </Text>
        </Pressable>

        {/* Contacts */}
        <Text style={styles.section}>Your contacts</Text>
        {/* Only the contacts that have been added (up to 5), in slot order */}
        {contacts.length === 0 ? (
          <View style={[styles.contact, styles.contactEmpty]}>
            <Text style={styles.emptyText}>No contacts added yet. Ask the operator to add one.</Text>
          </View>
        ) : (
          [...contacts]
            .sort((a, b) => a.slot - b.slot)
            .map((c) => (
              <ContactCard key={c.slot} contact={c} balance={balance} prices={prices} focus={focus} />
            ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function ContactCard({
  contact,
  balance,
  prices,
  focus,
}: {
  contact: Contact;
  balance: number;
  prices: Prices;
  focus: ReturnType<typeof usePanelMenu>;
}) {
  const { slot } = contact;
  return (
    <View style={styles.contact}>
      <View style={styles.avatar}>
        <Text style={styles.avatarText}>{contact.name.slice(0, 1).toUpperCase()}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.contactSlot}>Contact {slot}</Text>
        <Text style={styles.contactName}>{contact.name}</Text>
        {contact.phone ? <Text style={styles.contactPhone}>{prettyPhone(contact.phone)}</Text> : null}
      </View>
      {/* Call buttons: greyed out if the balance can't pay the first minute */}
      <View style={styles.callButtons}>
        <CallButton
          label="Video"
          enabled={balance >= Number(prices.video)}
          onPress={() => startCall(slot, 'video')}
          focus={focus(`video-${slot}`)}
        />
        <CallButton
          label="Audio"
          enabled={balance >= Number(prices.audio)}
          onPress={() => startCall(slot, 'audio')}
          focus={focus(`audio-${slot}`)}
        />
      </View>
    </View>
  );
}

// A double tap used to open two call screens and start two calls, leaving the
// kiosk stuck on a frozen call screen (pitch test P10, 2026-12-08). Only the
// first tap counts; the call screen also refuses to start a second call.
let lastStartAt = 0;
function startCall(slot: number, type: 'video' | 'audio') {
  const now = Date.now();
  if (now - lastStartAt < 2000) return;
  lastStartAt = now;
  router.push({ pathname: '/call', params: { slot: String(slot), kind: type } });
}

function CallButton({
  label,
  enabled,
  onPress,
  focus,
}: {
  label: string;
  enabled: boolean;
  onPress: () => void;
  focus: { ref?: ComponentProps<typeof Pressable>['ref']; style: object | null };
}) {
  return (
    <Pressable
      ref={focus.ref}
      disabled={!enabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.callButton,
        label === 'Audio' && styles.callButtonAudio,
        !enabled && styles.callButtonOff,
        focus.style,
        pressed && { opacity: 0.7 },
      ]}>
      <MaterialIcons
        name={label === 'Video' ? 'videocam' : 'call'}
        size={22}
        color={label === 'Audio' ? colors.primary : '#fff'}
      />
      <Text style={[styles.callButtonText, label === 'Audio' && { color: colors.primary }]}>{label}</Text>
    </Pressable>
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
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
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
  contactPhone: { fontSize: 15, color: colors.muted, marginTop: 2, letterSpacing: 0.5 },
  emptyText: { fontSize: 15, color: colors.muted },
  callButtons: { gap: 8 },
  callButton: {
    backgroundColor: colors.success,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    minWidth: 120,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
  },
  callButtonAudio: { backgroundColor: '#e3ebff' },
  callButtonOff: { opacity: 0.35 },
  callButtonText: { color: '#fff', fontSize: 17, fontWeight: '800' },
});
