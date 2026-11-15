import { MaterialIcons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';

// Missed calls and low-balance alerts (removed after 7 days).
type Notice = {
  id: number;
  kind: 'missed_call' | 'low_balance';
  created_at: string;
  read_at: string | null;
  students: { full_name: string } | null;
};

function ago(iso: string) {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export default function NotificationsScreen() {
  const { refresh } = useAuth();
  const [list, setList] = useState<Notice[] | null>(null);

  useFocusEffect(
    useCallback(() => {
      (async () => {
        // The database rules only return this parent's own, unexpired notifications.
        const { data } = await supabase
          .from('notifications')
          .select('id, kind, created_at, read_at, students(full_name)')
          .eq('recipient', 'parent')
          .order('created_at', { ascending: false })
          .limit(100);
        setList((data ?? []) as unknown as Notice[]);
        await supabase.rpc('parent_mark_read');
        refresh(); // clears the red badge on the home screen
      })();
    }, [refresh]),
  );

  if (list === null) return <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {list.length === 0 ? <Text style={styles.empty}>Nothing new.</Text> : null}
      {list.map((n) => {
        const name = n.students?.full_name ?? 'Your child';
        const missed = n.kind === 'missed_call';
        return (
          <View key={n.id} style={[styles.item, !n.read_at && styles.unread]}>
            <MaterialIcons
              name={missed ? 'phone-missed' : 'account-balance-wallet'}
              size={28}
              color={missed ? colors.danger : colors.primary}
            />
            <View style={{ flex: 1 }}>
              <Text style={styles.text}>
                {missed ? `Missed call from ${name}` : `${name}'s balance is below 20 tokens`}
              </Text>
              <Text style={styles.time}>{ago(n.created_at)}</Text>
            </View>
          </View>
        );
      })}
      <Text style={styles.note}>Notifications are removed after 7 days.</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, width: '100%', maxWidth: 560, alignSelf: 'center' },
  empty: { fontSize: 16, color: colors.muted, textAlign: 'center', marginTop: 40 },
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
  unread: { borderColor: colors.primary },
  text: { fontSize: 16, fontWeight: '700', color: colors.text },
  time: { fontSize: 13, color: colors.muted, marginTop: 4 },
  note: { fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: 16 },
});
