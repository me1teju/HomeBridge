import { MaterialIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { highlight, usePanelKeys } from '@/lib/panelKeys';
import { usePanelConnected } from '@/lib/panel';
import { useSession, type Notice } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';

// "Call me" messages from parents. Shown only after login, no limit on how many,
// and each one disappears by itself after 7 days (the server leaves them out).

function ago(iso: string) {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

function text(n: Notice) {
  const who = n.contact_name ?? (n.slot ? `Contact ${n.slot}` : 'Your family');
  const slot = n.contact_name && n.slot ? ` (Contact ${n.slot})` : '';
  return `${who}${slot} wants to speak with you`;
}

export default function NotificationsScreen() {
  const { session, refresh } = useSession();

  // Opening this screen marks the messages as read (the home screen counts only
  // new ones). The ones that were new stay marked "New" until the screen closes.
  const sessionId = session?.id;
  const [wasNew] = useState(() => new Set((session?.notifications ?? []).filter((n) => !n.read).map((n) => n.id)));
  useEffect(() => {
    (async () => {
      if (sessionId) await supabase.rpc('kiosk_mark_notices_read', { p_session_id: sessionId });
      refresh();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pi front panel: OK or BACK goes back.
  const panel = usePanelConnected();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrolled = useRef(0);
  usePanelKeys((key) => {
    if (key === 'ok' || key === 'back') router.back();
    else scroll.current?.scrollTo({ y: Math.max(0, scrolled.current + (key === 'down' ? 250 : -250)) });
  });

  if (!session) return null;
  const list = session.notifications;

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView
        ref={scroll}
        onScroll={(e) => (scrolled.current = e.nativeEvent.contentOffset.y)}
        scrollEventThrottle={16}
        contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Pressable onPress={() => router.back()} style={[styles.back, panel && highlight]}>
            <Text style={styles.backText}>‹ Back</Text>
          </Pressable>
          <Text style={styles.title}>Messages</Text>
        </View>

        {list.length === 0 ? (
          <Text style={styles.empty}>No messages from your family right now.</Text>
        ) : (
          list.map((n) => (
            <View key={n.id} style={[styles.item, wasNew.has(n.id) && styles.itemNew]}>
              <MaterialIcons name="phone-callback" size={28} color={colors.primary} />
              <View style={{ flex: 1 }}>
                <Text style={styles.itemText}>{text(n)}</Text>
                <Text style={styles.itemTime}>{ago(n.created_at)}</Text>
              </View>
              {wasNew.has(n.id) ? <Text style={styles.newBadge}>New</Text> : null}
            </View>
          ))
        )}

        <Text style={styles.note}>Messages are removed after 7 days.</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, width: '100%', maxWidth: 640, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 18 },
  back: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: colors.card,
  },
  backText: { fontSize: 17, fontWeight: '700', color: colors.primary },
  title: { fontSize: 26, fontWeight: '800', color: colors.text },
  empty: { fontSize: 17, color: colors.muted, textAlign: 'center', marginTop: 40 },
  item: {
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
  itemNew: { borderColor: colors.primary, borderWidth: 2 },
  newBadge: {
    backgroundColor: colors.primary,
    color: '#fff',
    fontWeight: '800',
    fontSize: 13,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
  itemText: { fontSize: 18, fontWeight: '700', color: colors.text },
  itemTime: { fontSize: 14, color: colors.muted, marginTop: 4 },
  note: { fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: 20 },
});
