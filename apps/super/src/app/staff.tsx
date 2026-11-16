import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Button, Card, Message, Page } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { confirm } from '@/lib/confirm';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';

// Super users screen: make super users active or inactive.
// (Zones are managed on the Zones screen.) An inactive super user is logged out
// at once. You can't deactivate yourself or the last active super user.
// Adding a new super user is still done in the Supabase dashboard.

type Member = { id: string; full_name: string; is_active: boolean };

export default function SuperUsersScreen() {
  const { staff: me } = useAuth();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('staff')
      .select('id, full_name, is_active')
      .eq('role', 'super_user')
      .order('full_name');
    if (error) return setError(error.message);
    setError(null);
    setMembers((data ?? []) as Member[]);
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
      <Text style={styles.help}>An inactive super user can't log in to this app.</Text>

      <Card title={`Active (${active.length})`}>
        {active.length === 0 ? <Text style={styles.muted}>Nobody.</Text> : null}
        {active.map((m) => (
          <Row key={m.id} m={m} isMe={m.id === me?.id} onChanged={load} />
        ))}
      </Card>

      <Card title={`Inactive (${inactive.length})`}>
        {inactive.length === 0 ? <Text style={styles.muted}>Nobody.</Text> : null}
        {inactive.map((m) => (
          <Row key={m.id} m={m} isMe={false} onChanged={load} />
        ))}
      </Card>

      <Text style={styles.help}>To add a new super user, create them in the Supabase dashboard for now.</Text>
    </Page>
  );
}

function Row({ m, isMe, onChanged }: { m: Member; isMe: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function run(active: boolean) {
    if (!active) {
      const ok = await confirm(`Deactivate ${m.full_name}?`, `${m.full_name} will be logged out at once.`, 'Deactivate');
      if (!ok) return;
    }
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc('set_staff_active', { p_staff_id: m.id, p_active: active });
    setBusy(false);
    if (error) return setMsg(error.message);
    onChanged();
  }

  return (
    <View style={styles.row}>
      <View style={styles.rowTop}>
        <Text style={[styles.name, !m.is_active && styles.inactiveName]}>
          {m.full_name}
          {isMe ? <Text style={styles.muted}> (you)</Text> : null}
        </Text>
        {isMe ? null : (
          <View style={styles.action}>
            {m.is_active ? (
              <Button title="Deactivate" variant="danger" onPress={() => run(false)} busy={busy} />
            ) : (
              <Button title="Reactivate" variant="secondary" onPress={() => run(true)} busy={busy} />
            )}
          </View>
        )}
      </View>
      <Message text={msg} />
    </View>
  );
}

const styles = StyleSheet.create({
  help: { fontSize: 14, color: colors.muted, marginBottom: 12 },
  muted: { fontSize: 14, color: colors.muted, fontWeight: '400' },
  row: { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 12 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  name: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.text },
  inactiveName: { color: colors.muted },
  // Button has a built-in top margin; cancel it inside a row
  action: { minWidth: 130, marginTop: -22 },
});
