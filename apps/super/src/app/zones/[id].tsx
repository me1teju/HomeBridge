import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { OperatorSelect } from '@/components/OperatorSelect';
import { Badge, Button, Card, Field, Message, Page } from '@/components/ui';
import { confirm } from '@/lib/confirm';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';
import { loadCampusToday, tokens, unlockCampus, type CampusToday } from '@/lib/rechargeLimits';
import { cleanZoneId, isCampusCode, listZones, randomPin, when, type Zone } from '@/lib/zones';

type Msg = { text: string; ok: boolean } | null;

// One zone: edit its ID and name, see / change its PIN, block, remove.
export default function ZoneScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [zone, setZone] = useState<Zone | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await listZones();
    if (r.error) return setError(r.error);
    const z = r.zones?.find((x) => x.id === id) ?? null;
    if (!z) return setError('This campus no longer exists.');
    setError(null);
    setZone(z);
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  if (!zone) {
    return error ? (
      <Page>
        <Message text={error} />
      </Page>
    ) : (
      <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />
    );
  }

  return (
    <Page>
      <Message text={error} />
      <View style={styles.header}>
        <Text style={styles.zoneId}>{zone.login_id}</Text>
        {zone.is_active ? <Badge text="Active" tone="success" /> : <Badge text="Blocked" tone="danger" />}
      </View>
      <Text style={styles.help}>
        {zone.name} · {zone.kiosks} kiosk{zone.kiosks === 1 ? '' : 's'}
      </Text>

      <RechargeTodayCard zone={zone} />
      <DetailsCard zone={zone} onSaved={load} />
      <PinCard zone={zone} onSaved={load} />
      <BlockCard zone={zone} onSaved={load} />
      <RemoveCard zone={zone} />
    </Page>
  );
}

// ---- Recharges today vs the daily limits (2026-12-07) -------------------------
function RechargeTodayCard({ zone }: { zone: Zone }) {
  const [today, setToday] = useState<CampusToday | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  const load = useCallback(async () => {
    const r = await loadCampusToday(zone.id);
    if (r.error) return setMsg({ text: r.error, ok: false });
    setToday(r.today);
  }, [zone.id]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  if (!today) return msg ? <Message text={msg.text} /> : null;
  const alert = today.stopped_alert;
  const paused = alert !== null && alert.unlocked_at === null;

  async function onUnlock() {
    if (!alert || busy) return;
    const ok = await confirm(
      'Allow more recharges?',
      `${zone.login_id} can recharge with no limit for the rest of today. From midnight the normal limit applies again.`,
      'Allow',
    );
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    const err = await unlockCampus(alert.id);
    setBusy(false);
    setMsg(err ? { text: err, ok: false } : { text: 'This campus can recharge again today.', ok: true });
    load();
  }

  return (
    <Card title="Recharges today">
      <Text style={styles.todayTotal}>
        {tokens(today.total)} <Text style={styles.todayOf}>of {tokens(today.stop_at)} tokens</Text>
      </Text>
      <Text style={styles.help}>
        Alert at {tokens(today.notify_at)}. Undone recharges and super users' recharges don't count.
      </Text>
      {paused ? (
        <>
          <Text style={styles.paused}>
            Paused: {alert.refused_count} recharge{alert.refused_count === 1 ? ' was' : 's were'} refused today.
          </Text>
          <Button title="Allow more today" onPress={onUnlock} busy={busy} />
        </>
      ) : alert?.unlocked_at ? (
        <Text style={styles.help}>
          No limit for the rest of today (allowed by {alert.unlocked_by_name}, {when(alert.unlocked_at)}).
        </Text>
      ) : null}
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
    </Card>
  );
}

// ---- Zone ID and name ------------------------------------------------------
function DetailsCard({ zone, onSaved }: { zone: Zone; onSaved: () => void }) {
  const [zoneId, setZoneId] = useState(zone.login_id);
  const [name, setName] = useState(zone.name);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  // A campus code (MYP01) can never change; an old-style ID (ZONE-01) can change once, to a code.
  const locked = isCampusCode(zone.login_id);
  const idChanged = zoneId !== zone.login_id;
  const changed = idChanged || name.trim() !== zone.name;
  const idOk = !idChanged || isCampusCode(zoneId);

  async function onSave() {
    if (!changed || busy) return;
    if (zoneId !== zone.login_id) {
      const ok = await confirm(
        'Change the Campus ID?',
        `The team must log in with ${zoneId} from now on. They stay logged in on phones that are already logged in. ` +
          `New roll numbers will start with ${zoneId}, so it can never be changed again.`,
        'Change',
      );
      if (!ok) return;
    }
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc('super_update_zone', {
      p_staff_id: zone.id,
      p_login_id: zoneId,
      p_name: name,
    });
    setBusy(false);
    if (error) return setMsg({ text: error.message, ok: false });
    setMsg({ text: 'Saved.', ok: true });
    onSaved();
  }

  return (
    <Card title="Campus ID and name">
      <Field
        label="Campus ID"
        value={zoneId}
        onChangeText={(t) => setZoneId(cleanZoneId(t).replace(/[ -]/g, '').slice(0, 5))}
        placeholder="e.g. MYP01"
        autoCapitalize="characters"
        autoCorrect={false}
        editable={!busy && !locked}
      />
      <Text style={styles.help}>
        {locked
          ? 'Roll numbers start with this Campus ID, so it can’t be changed.'
          : 'Old-style Campus ID. Change it once to 3 letters + 2 numbers (e.g. MYP01) before adding new students. After that it can’t be changed.'}
      </Text>
      <Field label="Campus name" value={name} onChangeText={setName} editable={!busy} onSubmitEditing={onSave} />
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
      <Button title="Save" onPress={onSave} disabled={!changed || !idOk} busy={busy} />
    </Card>
  );
}

// ---- PIN: see it, change it -----------------------------------------------
function PinCard({ zone, onSaved }: { zone: Zone; onSaved: () => void }) {
  const [shown, setShown] = useState<string | null>(null);
  const [newPin, setNewPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  // Hide the PIN again after 30 seconds.
  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => setShown(null), 30000);
    return () => clearTimeout(t);
  }, [shown]);

  async function onShow() {
    setMsg(null);
    const { data, error } = await supabase.rpc('super_view_zone_pin', { p_staff_id: zone.id });
    if (error) return setMsg({ text: error.message, ok: false });
    setShown(String(data));
  }

  async function onChange() {
    if (!/^\d{6}$/.test(newPin) || busy) return;
    const ok = await confirm(
      'Change the PIN?',
      `Everyone using ${zone.login_id} will be logged out and must log in with the new PIN.`,
      'Change PIN',
    );
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc('super_set_zone_pin', { p_staff_id: zone.id, p_pin: newPin });
    setBusy(false);
    if (error) return setMsg({ text: error.message, ok: false });
    setShown(newPin);
    setNewPin('');
    setMsg({ text: 'New PIN saved. Everyone using this campus was logged out.', ok: true });
    onSaved();
  }

  async function onUnlock() {
    setBusy(true);
    const { error } = await supabase.rpc('super_set_zone_blocked', { p_staff_id: zone.id, p_blocked: false });
    setBusy(false);
    if (error) return setMsg({ text: error.message, ok: false });
    setMsg({ text: 'Unlocked. The team can try the PIN again.', ok: true });
    onSaved();
  }

  return (
    <Card title="PIN">
      {zone.pin_set ? (
        <>
          <Text style={styles.help}>{zone.pin_set_at ? `Set on ${when(zone.pin_set_at)}.` : ''}</Text>
          <View style={styles.pinRow}>
            <Text style={styles.pin}>{shown ?? '••••••'}</Text>
            <View style={{ flex: 1 }}>
              {shown ? (
                <Button title="Hide" variant="secondary" onPress={() => setShown(null)} />
              ) : (
                <Button title="Show PIN" variant="secondary" onPress={onShow} />
              )}
            </View>
          </View>
        </>
      ) : (
        <Badge text="No PIN yet: the campus can't log in" tone="danger" />
      )}

      {zone.locked_until ? (
        <View style={{ marginTop: 12 }}>
          <Text style={styles.warn}>
            Locked after 5 wrong PINs, until {when(zone.locked_until)}.
          </Text>
          {zone.is_active ? <Button title="Unlock now" variant="secondary" onPress={onUnlock} busy={busy} /> : null}
        </View>
      ) : null}

      <Field
        label={zone.pin_set ? 'New PIN (6 numbers)' : 'PIN (6 numbers)'}
        value={newPin}
        onChangeText={(t) => setNewPin(t.replace(/\D/g, '').slice(0, 6))}
        keyboardType="number-pad"
        inputMode="numeric"
        maxLength={6}
        editable={!busy}
        onSubmitEditing={onChange}
      />
      <Button variant="link" title="Make a random PIN" onPress={() => setNewPin(randomPin())} disabled={busy} />
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
      <Button
        title={zone.pin_set ? 'Change PIN' : 'Set PIN'}
        onPress={onChange}
        disabled={!/^\d{6}$/.test(newPin)}
        busy={busy}
      />
    </Card>
  );
}

// ---- Block / unblock -------------------------------------------------------
function BlockCard({ zone, onSaved }: { zone: Zone; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function run(blocked: boolean) {
    if (blocked) {
      const ok = await confirm(
        `Block ${zone.login_id}?`,
        'Everyone using this campus is logged out at once and can\'t log in until you unblock it.',
        'Block',
      );
      if (!ok) return;
    }
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc('super_set_zone_blocked', { p_staff_id: zone.id, p_blocked: blocked });
    setBusy(false);
    if (error) return setMsg(error.message);
    onSaved();
  }

  return (
    <Card title={zone.is_active ? 'Block this campus' : 'This campus is blocked'}>
      <Text style={styles.help}>
        {zone.is_active
          ? 'For a short time, e.g. if the PIN was shared by mistake. The campus and its kiosks stay as they are.'
          : 'Nobody can log in with this Campus ID until you unblock it.'}
      </Text>
      <Message text={msg} />
      {zone.is_active ? (
        <Button title="Block campus" variant="danger" onPress={() => run(true)} busy={busy} />
      ) : (
        <Button title="Unblock campus" variant="secondary" onPress={() => run(false)} busy={busy} />
      )}
    </Card>
  );
}

// ---- Remove ------------------------------------------------------------------
function RemoveCard({ zone }: { zone: Zone }) {
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function onRemove() {
    // A zone with students needs a zone to take them over (the server checks this too).
    if (zone.students > 0 && !moveTo) {
      return setMsg(`This campus still has ${zone.students} student${zone.students === 1 ? '' : 's'}. Choose a campus to take them over.`);
    }
    const things = [
      zone.kiosks > 0 ? `${zone.kiosks} kiosk${zone.kiosks === 1 ? '' : 's'}` : '',
      zone.students > 0 ? `${zone.students} student${zone.students === 1 ? '' : 's'} (with their balances)` : '',
    ].filter(Boolean).join(' and ');
    const ok = await confirm(
      `Remove ${zone.login_id}?`,
      (things
        ? moveTo
          ? `Its ${things} will move to the campus you chose. `
          : `Its ${things} will have no campus. `
        : '') + 'The campus can\'t log in any more. Its past recharges stay in History. This can\'t be undone.',
      'Remove',
    );
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc('super_remove_zone', { p_staff_id: zone.id, p_move_kiosks_to: moveTo });
    setBusy(false);
    if (error) return setMsg(error.message);
    router.back();
  }

  return (
    <Card title="Remove this campus">
      <Text style={styles.help}>
        For good, e.g. when a campus is closed. Its Campus ID can never be used again.
      </Text>
      {zone.kiosks > 0 || zone.students > 0 ? (
        <>
          <Text style={styles.label}>
            Move its {zone.kiosks} kiosk{zone.kiosks === 1 ? '' : 's'} and {zone.students} student
            {zone.students === 1 ? '' : 's'} to:
          </Text>
          <OperatorSelect
            label="Campus"
            value={moveTo}
            onChange={setMoveTo}
            noneLabel={zone.students > 0 ? 'Choose a campus' : 'No campus (assign later)'}
            operatorsOnly
            activeOnly
            excludeId={zone.id}
          />
        </>
      ) : null}
      <Message text={msg} />
      <Button title="Remove campus" variant="danger" onPress={onRemove} busy={busy} />
    </Card>
  );
}

const styles = StyleSheet.create({
  todayTotal: { fontSize: 26, fontWeight: '800', color: colors.text },
  todayOf: { fontSize: 15, fontWeight: '600', color: colors.muted },
  paused: { fontSize: 14, fontWeight: '700', color: colors.danger, marginVertical: 8 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  zoneId: { fontSize: 26, fontWeight: '800', color: colors.primary, letterSpacing: 0.5 },
  help: { fontSize: 14, color: colors.muted, marginTop: 4, marginBottom: 8 },
  label: { fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6, marginTop: 4 },
  pinRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  pin: { fontSize: 30, fontWeight: '800', color: colors.text, letterSpacing: 6, minWidth: 140 },
  warn: { fontSize: 14, color: colors.danger, fontWeight: '700' },
});
