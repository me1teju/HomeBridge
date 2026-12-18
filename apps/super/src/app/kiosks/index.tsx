import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { OperatorSelect, UNASSIGNED } from '@/components/OperatorSelect';
import { Badge, Button, Card, Message, Page } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { confirm } from '@/lib/confirm';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';

// Kiosk devices: which are working right now and which are not.
// Super users see all kiosks, can filter by zone, and manage them.
// (Each zone sees only its own kiosks in the Admin app.)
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
  operator: { full_name: string; login_id: string | null } | null;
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
  const { staff } = useAuth();
  const isSuper = staff?.role === 'super_user';
  // Super users: show kiosks of one operator (null = all, UNASSIGNED = no operator).
  const [operatorId, setOperatorId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMsg, setBulkMsg] = useState<{ text: string; ok: boolean } | null>(null);
  // Kiosks using card login (2026-12-12), read on their own so an older server still shows the list.
  const [cardModes, setCardModes] = useState<Record<string, string>>({});

  // The database only returns an operator's own kiosks; super users get all.
  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('kiosks')
      .select('id, name, location, is_enabled, last_seen_at, app_version, pin_set_at, operator_id, operator:staff(full_name, login_id)')
      .order('name');
    setNow(Date.now());
    if (error) return setError(error.message);
    setError(null);
    setKiosks((data ?? []) as unknown as Kiosk[]);
    const { data: modes } = await supabase.from('kiosks').select('id, login_mode').neq('login_mode', 'id');
    setCardModes(Object.fromEntries((modes ?? []).map((m) => [m.id as string, m.login_mode as string])));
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

  const list = [...(kiosks ?? [])]
    .filter((k) =>
      operatorId === null ? true : operatorId === UNASSIGNED ? k.operator_id === null : k.operator_id === operatorId,
    )
    .sort((a, b) => ORDER[stateOf(a, now)] - ORDER[stateOf(b, now)]);
  const count = (s: State) => list.filter((k) => stateOf(k, now) === s).length;
  const oneOperator = operatorId !== null && operatorId !== UNASSIGNED;
  const operatorName = oneOperator ? (list[0]?.operator?.full_name ?? 'this campus') : '';

  function pickOperator(id: string | null) {
    setOperatorId(id);
    setBulkMsg(null);
  }

  // Super users: switch ALL kiosks of the chosen operator on or off.
  async function bulk(enabled: boolean) {
    if (!oneOperator) return;
    const ok = await confirm(
      `Switch ${enabled ? 'ON' : 'OFF'} all of ${operatorName}'s kiosks?`,
      enabled
        ? `Students will be able to log in again on all ${list.length} kiosks.`
        : `Students won't be able to log in on any of these ${list.length} kiosks until they are switched back on.`,
      enabled ? 'Switch all on' : 'Switch all off',
    );
    if (!ok) return;
    setBulkBusy(true);
    setBulkMsg(null);
    const { data, error } = await supabase.rpc('set_operator_kiosks_enabled', {
      p_operator_id: operatorId,
      p_enabled: enabled,
    });
    setBulkBusy(false);
    if (error) return setBulkMsg({ text: error.message, ok: false });
    const n = Number(data);
    setBulkMsg({
      text: n === 0 ? `Nothing to change: they were already all ${enabled ? 'on' : 'off'}.` : `${n} kiosk${n === 1 ? '' : 's'} switched ${enabled ? 'on' : 'off'}.`,
      ok: true,
    });
    load();
  }

  return (
    <Page>
      <Message text={error} />

      {isSuper ? (
        <View style={{ marginBottom: 14 }}>
          <OperatorSelect
            label="Campus"
            value={operatorId}
            onChange={pickOperator}
            noneLabel="All campuses"
            showUnassigned
            operatorsOnly
          />
        </View>
      ) : (
        <Text style={styles.help}>These are the kiosks you look after.</Text>
      )}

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

      {/* Bulk on/off: super users, when one operator is chosen */}
      {isSuper && oneOperator && list.length > 0 ? (
        <Card title={`All of ${operatorName}'s kiosks (${list.length})`}>
          <View style={styles.bulkRow}>
            <View style={{ flex: 1 }}>
              <Button title="Switch all off" variant="danger" onPress={() => bulk(false)} busy={bulkBusy} />
            </View>
            <View style={{ flex: 1 }}>
              <Button title="Switch all on" variant="secondary" onPress={() => bulk(true)} busy={bulkBusy} />
            </View>
          </View>
          {bulkMsg ? <Message text={bulkMsg.text} kind={bulkMsg.ok ? 'success' : 'error'} /> : null}
        </Card>
      ) : null}

      {isSuper ? (
        <>
          <Button title="+ Add kiosk" onPress={() => router.push('/kiosks/new')} />
          <View style={{ height: 8 }} />
          {/* Cable setup of a kiosk phone (2026-12-18), Android Super app only */}
          {Platform.OS === 'android' ? (
            <>
              <Button
                title="Set up a kiosk phone (USB cable)"
                variant="secondary"
                onPress={() => router.push('/kiosks/setup-phone' as Href)}
              />
              <View style={{ height: 8 }} />
            </>
          ) : null}
          <View style={{ height: 8 }} />
        </>
      ) : null}

      {list.length === 0 ? (
        <Text style={styles.empty}>
          {!isSuper
            ? 'No kiosks are assigned to you yet. Ask a super user.'
            : operatorId === null
              ? 'No kiosks registered yet.'
              : 'No kiosks for this campus.'}
        </Text>
      ) : (
        list.map((k) => {
          const s = stateOf(k, now);
          return (
            // Only super users can open a kiosk to manage it.
            <Pressable
              key={k.id}
              disabled={!isSuper}
              onPress={() => router.push({ pathname: '/kiosks/[id]', params: { id: k.id } })}
              style={({ pressed }) => [styles.item, s === 'inactive' && styles.itemProblem, pressed && { opacity: 0.6 }]}>
              <View style={[styles.dot, { backgroundColor: DOT[s] }]} />
              <View style={{ flex: 1 }}>
                <Text style={styles.name}>{k.name}</Text>
                {k.location ? <Text style={styles.sub}>{k.location}</Text> : null}
                <Text style={styles.sub}>
                  {ago(k.last_seen_at, now)}
                  {k.app_version ? ` · app ${k.app_version}` : ''}
                </Text>
                {isSuper && operatorId === null ? (
                  <Text style={styles.sub}>
                    Campus: {k.operator ? `${k.operator.login_id ?? ''} · ${k.operator.full_name}` : 'none'}
                  </Text>
                ) : null}
                {isSuper && !k.pin_set_at && k.is_enabled ? <Text style={styles.noPin}>No unlock PIN set</Text> : null}
                {cardModes[k.id] ? (
                  <Text style={styles.sub}>Login: {cardModes[k.id] === 'card' ? 'card only' : 'ID or card'}</Text>
                ) : null}
              </View>
              <Badge
                text={s === 'active' ? 'Active' : s === 'inactive' ? 'Inactive' : 'Switched off'}
                tone={s === 'active' ? 'success' : s === 'inactive' ? 'danger' : 'neutral'}
              />
            </Pressable>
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
  bulkRow: { flexDirection: 'row', gap: 10 },
  noPin: { fontSize: 13, color: colors.danger, fontWeight: '600', marginTop: 4 },
});
