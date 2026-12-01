import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Badge, Button, Message, Page } from '@/components/ui';
import { colors } from '@/lib/theme';
import { listZones, type Zone } from '@/lib/zones';

// Zones list. Each zone is one shared Admin-app login (Zone ID + PIN) for a team.
export default function ZonesScreen() {
  const [zones, setZones] = useState<Zone[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await listZones();
    setError(r.error);
    if (r.zones) setZones(r.zones);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  if (zones === null && !error) return <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />;

  return (
    <Page>
      <Message text={error} />
      <Text style={styles.help}>
        Each campus team shares one login for the Admin app: its Campus ID and a 6-digit PIN. Only super users can see or
        change a PIN.
      </Text>
      <Button title="+ Add campus" onPress={() => router.push('/zones/new')} />
      <View style={{ height: 16 }} />

      {(zones ?? []).length === 0 ? <Text style={styles.empty}>No campuses yet.</Text> : null}
      {(zones ?? []).map((z) => (
        <Pressable
          key={z.id}
          onPress={() => router.push({ pathname: '/zones/[id]', params: { id: z.id } })}
          style={({ pressed }) => [styles.item, !z.is_active && styles.itemOff, pressed && { opacity: 0.6 }]}>
          <View style={{ flex: 1 }}>
            <Text style={styles.zoneId}>{z.login_id}</Text>
            <Text style={styles.name}>{z.name}</Text>
            <Text style={styles.sub}>
              {z.kiosks} kiosk{z.kiosks === 1 ? '' : 's'} · {z.students} student{z.students === 1 ? '' : 's'}
            </Text>
          </View>
          <View style={styles.badges}>
            {!z.is_active ? <Badge text="Blocked" tone="danger" /> : <Badge text="Active" tone="success" />}
            {!z.pin_set ? <Badge text="No PIN" tone="danger" /> : null}
            {z.locked_until ? <Badge text="Locked" tone="danger" /> : null}
          </View>
        </Pressable>
      ))}
    </Page>
  );
}

const styles = StyleSheet.create({
  help: { fontSize: 14, color: colors.muted, marginBottom: 12 },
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
  itemOff: { backgroundColor: '#f7f7f7' },
  zoneId: { fontSize: 17, fontWeight: '800', color: colors.primary, letterSpacing: 0.5 },
  name: { fontSize: 15, fontWeight: '600', color: colors.text, marginTop: 2 },
  sub: { fontSize: 13, color: colors.muted, marginTop: 2 },
  badges: { alignItems: 'flex-end', gap: 6 },
});
