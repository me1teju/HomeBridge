import { MaterialIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSession } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';

// The logged-in student's own calls of the last 7 days (like the parent app's
// "Recent calls"). Read from the server with kiosk_recent_calls, which only
// answers for this kiosk's open session.

type KioskCall = {
  call_id: string;
  call_type: 'audio' | 'video';
  created_at: string;
  outcome: 'answered' | 'missed' | 'declined' | 'cancelled' | 'ringing';
  seconds: number;
  tokens: number | string;
  names: string | null;
};

// "3 min 05 sec" / "45 sec"
function duration(secs: number) {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m > 0 ? `${m} min ${String(s).padStart(2, '0')} sec` : `${s} sec`;
}

// "Today, 4:05 pm" / "Yesterday, 9:30 am" / "Sat 14 Nov, 6:10 pm"
function when(iso: string) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
  const day = (x: Date) => x.toDateString();
  if (day(d) === day(new Date())) return `Today, ${time}`;
  if (day(d) === day(new Date(Date.now() - 86400000))) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}

function prettyTokens(n: number | string) {
  const v = Number(n);
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

const NOT_ANSWERED: Record<string, string> = {
  missed: 'Not answered',
  declined: 'Declined',
  cancelled: 'Cancelled',
  ringing: 'Ringing…',
};

export default function HistoryScreen() {
  const { session } = useSession();
  const sessionId = session?.id;
  const [calls, setCalls] = useState<KioskCall[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!sessionId) return;
    (async () => {
      const { data, error: e } = await supabase.rpc('kiosk_recent_calls', { p_session_id: sessionId });
      if (e) setError(e.message);
      else setCalls((data ?? []) as KioskCall[]);
    })();
  }, [sessionId]);

  if (!session) return null;

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Pressable onPress={() => router.back()} style={styles.back}>
            <Text style={styles.backText}>‹ Back</Text>
          </Pressable>
          <Text style={styles.title}>Call history</Text>
        </View>

        {error ? (
          <Text style={styles.empty}>{error}</Text>
        ) : !calls ? (
          <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 40 }} />
        ) : calls.length === 0 ? (
          <Text style={styles.empty}>No calls in the last 7 days.</Text>
        ) : (
          calls.map((c) => {
            const answered = c.outcome === 'answered';
            const red = c.outcome === 'missed' || c.outcome === 'declined';
            const tokens = Number(c.tokens);
            return (
              <View key={c.call_id} style={styles.item}>
                <MaterialIcons
                  name={red ? 'phone-missed' : c.call_type === 'video' ? 'videocam' : 'call'}
                  size={28}
                  color={red ? colors.danger : answered ? colors.primary : colors.muted}
                />
                <View style={{ flex: 1 }}>
                  <Text style={styles.name}>{c.names ?? 'Call'}</Text>
                  <Text style={styles.time}>
                    {c.call_type === 'video' ? 'Video' : 'Audio'} · {when(c.created_at)}
                  </Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={[styles.result, red && { color: colors.danger }, !answered && !red && { color: colors.muted }]}>
                    {answered ? duration(c.seconds) : NOT_ANSWERED[c.outcome]}
                  </Text>
                  {tokens > 0 ? <Text style={styles.tokens}>{prettyTokens(tokens)} tokens</Text> : null}
                </View>
              </View>
            );
          })
        )}

        <Text style={styles.note}>Calls from the last 7 days.</Text>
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
  name: { fontSize: 18, fontWeight: '700', color: colors.text },
  time: { fontSize: 14, color: colors.muted, marginTop: 4 },
  result: { fontSize: 16, fontWeight: '700', color: colors.text },
  tokens: { fontSize: 13, color: colors.muted, marginTop: 4 },
  note: { fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: 20 },
});
