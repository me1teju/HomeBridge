import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Badge, Card, Message, Page } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';

// Kiosk devices: which are working right now and which are not.
// A zone sees only the kiosks assigned to it (the database enforces this), read-only.
// Adding kiosks, assigning them and kiosk PINs are done in the Super app.
// Each kiosk sends a "still online" signal (last_seen_at) about once a minute
// (the kiosk app part comes in Phase 8). If we haven't heard from it for
// ACTIVE_MINUTES, it shows as inactive.
const ACTIVE_MINUTES = 5;
const REFRESH_SECONDS = 30;

type Kiosk = {
  id: string;
  name: string;
  location: string | null;
  is_enabled: boolean;
  last_seen_at: string | null;
  app_version: string | null;
  pin_set_at: string | null;
  operator_id: string | null;
  operator: { full_name: string } | null;
};

type State = 'active' | 'inactive' | 'disabled';

function stateOf(k: Kiosk, now: number): State {
  if (!k.is_enabled) return 'disabled';
  if (!k.last_seen_at) return 'inactive';
  return now - new Date(k.last_seen_at).getTime() < ACTIVE_MINUTES * 60 * 1000 ? 'active' : 'inactive';
}

// "just now", "4 min ago", "3 h ago", "2 days ago"
function ago(iso: string | null, now: number) {
  if (!iso) return 'Never connected';
  const mins = Math.floor((now - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'Last seen just now';
  if (mins < 60) return `Last seen ${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Last seen ${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `Last seen ${days} day${days === 1 ? '' : 's'} ago`;
}

// Problems first: inactive, then active, then switched off.
const ORDER: Record<State, number> = { inactive: 0, active: 1, disabled: 2 };

export default function KiosksScreen() {
  const [kiosks, setKiosks] = useState<Kiosk[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  // The database only returns an operator's own kiosks; super users get all.
  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('kiosks')
      .select('id, name, location, is_enabled, last_seen_at, app_version, pin_set_at, operator_id, operator:staff(full_name)')
      .order('name');
    setNow(Date.now());
    if (error) return setError(error.message);
    setError(null);
    setKiosks((data ?? []) as unknown as Kiosk[]);
  }, []);

  // Load when the screen opens…
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  // …and refresh every 30 seconds while it stays open.
  useEffect(() => {
    const t = setInterval(load, REFRESH_SECONDS * 1000);
    return () => clearInterval(t);
  }, [load]);

  if (kiosks === null && !error) return <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />;

  const list = [...(kiosks ?? [])].sort((a, b) => ORDER[stateOf(a, now)] - ORDER[stateOf(b, now)]);
  const count = (s: State) => list.filter((k) => stateOf(k, now) === s).length;

  return (
    <Page>
      <Message text={error} />

      <Text style={styles.help}>These are the kiosks your campus looks after.</Text>

      {/* Summary */}
      <Card>
        <View style={styles.summary}>
          <View style={styles.stat}>
            <Text style={[styles.statNum, { color: colors.success }]}>{count('active')}</Text>
            <Text style={styles.statLabel}>Active</Text>
          </View>
          <View style={styles.stat}>
            <Text style={[styles.statNum, { color: colors.danger }]}>{count('inactive')}</Text>
            <Text style={styles.statLabel}>Inactive</Text>
          </View>
          {count('disabled') > 0 ? (
            <View style={styles.stat}>
              <Text style={[styles.statNum, { color: colors.muted }]}>{count('disabled')}</Text>
              <Text style={styles.statLabel}>Switched off</Text>
            </View>
          ) : null}
        </View>
        <Text style={styles.help}>
          Active = checked in during the last {ACTIVE_MINUTES} minutes. This list refreshes by itself every{' '}
          {REFRESH_SECONDS} seconds.
        </Text>
      </Card>

      {list.length === 0 ? (
        <Text style={styles.empty}>No kiosks are assigned to your campus yet. Ask your super user.</Text>
      ) : (
        list.map((k) => {
          const s = stateOf(k, now);
          return (
            <View key={k.id} style={[styles.item, s === 'inactive' && styles.itemProblem]}>
              <View style={[styles.dot, { backgroundColor: DOT[s] }]} />
              <View style={{ flex: 1 }}>
                <Text style={styles.name}>{k.name}</Text>
                {k.location ? <Text style={styles.sub}>{k.location}</Text> : null}
                <Text style={styles.sub}>
                  {ago(k.last_seen_at, now)}
                  {k.app_version ? ` · app ${k.app_version}` : ''}
                </Text>
              </View>
              <Badge
                text={s === 'active' ? 'Active' : s === 'inactive' ? 'Inactive' : 'Switched off'}
                tone={s === 'active' ? 'success' : s === 'inactive' ? 'danger' : 'neutral'}
              />
            </View>
          );
        })
      )}
    </Page>
  );
}

const DOT: Record<State, string> = { active: colors.success, inactive: colors.danger, disabled: colors.border };

const styles = StyleSheet.create({
  summary: { flexDirection: 'row', gap: 24 },
  stat: { alignItems: 'flex-start' },
  statNum: { fontSize: 32, fontWeight: '800' },
  statLabel: { fontSize: 14, color: colors.muted },
  help: { fontSize: 13, color: colors.muted, marginTop: 10 },
  empty: { color: colors.muted, textAlign: 'center', marginTop: 24 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 14,
    marginBottom: 8,
  },
  itemProblem: { borderColor: '#f3c4c4' },
  dot: { width: 12, height: 12, borderRadius: 6 },
  name: { fontSize: 16, fontWeight: '700', color: colors.text },
  sub: { fontSize: 13, color: colors.muted, marginTop: 2 },
});
