import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { OperatorSelect } from '@/components/OperatorSelect';
import { Badge, Button, Card, Message, Page } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { confirm } from '@/lib/confirm';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';

// Staff screen (super users only): make operators and super users active or inactive.
// An inactive person is locked out at once; their past recharges are kept.
// Adding new staff still happens in the Supabase dashboard for now.

type Member = {
  id: string;
  full_name: string;
  role: 'operator' | 'super_user';
  is_active: boolean;
  kiosks: number;
};

export default function StaffScreen() {
  const { staff: me } = useAuth();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [s, k] = await Promise.all([
      supabase.from('staff').select('id, full_name, role, is_active').order('full_name'),
      supabase.from('kiosks').select('operator_id'),
    ]);
    if (s.error) return setError(s.error.message);
    setError(null);
    const counts = new Map<string, number>();
    for (const row of (k.data ?? []) as { operator_id: string | null }[]) {
      if (row.operator_id) counts.set(row.operator_id, (counts.get(row.operator_id) ?? 0) + 1);
    }
    setMembers(
      ((s.data ?? []) as Omit<Member, 'kiosks'>[]).map((m) => ({ ...m, kiosks: counts.get(m.id) ?? 0 })),
    );
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  if (members === null && !error) return <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />;

  const active = (members ?? []).filter((m) => m.is_active);
  const inactive = (members ?? []).filter((m) => !m.is_active);

  return (
    <Page>
      <Message text={error} />
      <Text style={styles.help}>
        An inactive person can't log in or see anything. Their past recharges stay in History.
      </Text>

      <Card title={`Active (${active.length})`}>
        {active.length === 0 ? <Text style={styles.muted}>Nobody.</Text> : null}
        {active.map((m) => (
          <StaffRow key={m.id} m={m} isMe={m.id === me?.id} onChanged={load} />
        ))}
      </Card>

      <Card title={`Inactive (${inactive.length})`}>
        {inactive.length === 0 ? <Text style={styles.muted}>Nobody.</Text> : null}
        {inactive.map((m) => (
          <StaffRow key={m.id} m={m} isMe={false} onChanged={load} />
        ))}
      </Card>

      <Text style={styles.help}>
        To add a new operator, create them in the Supabase dashboard for now (adding from the app comes later).
      </Text>
    </Page>
  );
}

function StaffRow({ m, isMe, onChanged }: { m: Member; isMe: boolean; onChanged: () => void }) {
  // When deactivating an operator who has kiosks, first ask who takes them over.
  const [askKiosks, setAskKiosks] = useState(false);
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  async function run(active: boolean, moveKiosksTo: string | null) {
    setBusy(true);
    setMsg(null);
    const { data, error } = await supabase.rpc('set_staff_active', {
      p_staff_id: m.id,
      p_active: active,
      p_move_kiosks_to: moveKiosksTo,
    });
    setBusy(false);
    if (error) return setMsg({ text: error.message, ok: false });
    setAskKiosks(false);
    setMoveTo(null);
    const moved = Number(data);
    if (moved > 0) setMsg({ text: `${moved} kiosk${moved === 1 ? '' : 's'} moved.`, ok: true });
    onChanged();
  }

  async function onDeactivate() {
    if (m.kiosks > 0) return setAskKiosks(true); // pick who takes over first
    const ok = await confirm(
      `Deactivate ${m.full_name}?`,
      `${m.full_name} will be logged out and can't use the admin app until reactivated.`,
      'Deactivate',
    );
    if (ok) run(false, null);
  }

  async function onConfirmWithKiosks() {
    const ok = await confirm(
      `Deactivate ${m.full_name}?`,
      moveTo
        ? `Their ${m.kiosks} kiosk${m.kiosks === 1 ? '' : 's'} will move to the operator you chose.`
        : `Their ${m.kiosks} kiosk${m.kiosks === 1 ? '' : 's'} will stay with them, and only super users will see ${m.kiosks === 1 ? 'it' : 'them'}.`,
      'Deactivate',
    );
    if (ok) run(false, moveTo);
  }

  return (
    <View style={styles.row}>
      <View style={styles.rowTop}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.name, !m.is_active && styles.inactiveName]}>
            {m.full_name}
            {isMe ? <Text style={styles.muted}> (you)</Text> : null}
          </Text>
          <View style={styles.badges}>
            <Badge
              text={m.role === 'super_user' ? 'Super user' : 'Operator'}
              tone={m.role === 'super_user' ? 'neutral' : 'success'}
            />
            {m.role === 'operator' ? (
              <Text style={styles.muted}>
                {m.kiosks} kiosk{m.kiosks === 1 ? '' : 's'}
              </Text>
            ) : null}
          </View>
        </View>

        {isMe ? null : m.is_active ? (
          askKiosks ? null : (
            <View style={styles.action}>
              <Button title="Deactivate" variant="danger" onPress={onDeactivate} busy={busy} />
            </View>
          )
        ) : (
          <View style={styles.action}>
            <Button title="Reactivate" variant="secondary" onPress={() => run(true, null)} busy={busy} />
          </View>
        )}
      </View>

      {/* Who takes over this operator's kiosks? */}
      {askKiosks ? (
        <View style={styles.ask}>
          <Text style={styles.askTitle}>
            {m.full_name} looks after {m.kiosks} kiosk{m.kiosks === 1 ? '' : 's'}. Move {m.kiosks === 1 ? 'it' : 'them'} to:
          </Text>
          <OperatorSelect
            label="Move to"
            value={moveTo}
            onChange={setMoveTo}
            noneLabel="Nobody (keep with them)"
            operatorsOnly
            activeOnly
            excludeId={m.id}
          />
          <View style={styles.askButtons}>
            <View style={{ flex: 1 }}>
              <Button title="Deactivate" variant="danger" onPress={onConfirmWithKiosks} busy={busy} />
            </View>
            <View style={{ flex: 1 }}>
              <Button title="Cancel" variant="secondary" onPress={() => setAskKiosks(false)} disabled={busy} />
            </View>
          </View>
        </View>
      ) : null}

      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  help: { fontSize: 14, color: colors.muted, marginBottom: 12 },
  muted: { fontSize: 14, color: colors.muted, fontWeight: '400' },
  row: { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 12 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  name: { fontSize: 16, fontWeight: '700', color: colors.text },
  inactiveName: { color: colors.muted },
  badges: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 6 },
  // Button has a built-in top margin; cancel it inside a row
  action: { minWidth: 130, marginTop: -22 },
  ask: { marginTop: 12, padding: 12, borderRadius: 10, backgroundColor: '#fff8f0', gap: 10 },
  askTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
  askButtons: { flexDirection: 'row', gap: 10, marginTop: -12 },
});
