import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { OperatorSelect } from '@/components/OperatorSelect';
import { Badge, Button, Card, Field, Message, Page } from '@/components/ui';
import { confirm } from '@/lib/confirm';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';

type Kiosk = {
  id: string;
  name: string;
  location: string | null;
  is_enabled: boolean;
  last_seen_at: string | null;
  app_version: string | null;
  pin_set_at: string | null;
  operator_id: string | null;
  auth_user_id: string | null;
  paired_at: string | null;
};

// How students log in at this kiosk (card login, 2026-12-12). Read separately from the rest, so
// this page still works on a server without the column (then the card is simply not shown).
type LoginMode = 'id' | 'card' | 'id_or_card';
const LOGIN_MODES: { mode: LoginMode; title: string; help: string }[] = [
  { mode: 'id', title: 'ID only', help: 'Students type their student ID (the old way).' },
  {
    mode: 'id_or_card',
    title: 'ID or card',
    help: 'Students can type their ID or put their card in the slot. Good while students are getting cards.',
  },
  {
    mode: 'card',
    title: 'Card only',
    help: 'Students must put their card in the slot. Taking it out logs them out and ends a call. Typed IDs are refused.',
  },
];

function when(iso: string) {
  return new Date(iso).toLocaleString([], {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function KioskScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [kiosk, setKiosk] = useState<Kiosk | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loginMode, setLoginMode] = useState<LoginMode | null>(null);

  const load = useCallback(async () => {
    const { data } = await supabase
      .from('kiosks')
      .select('id, name, location, is_enabled, last_seen_at, app_version, pin_set_at, operator_id, auth_user_id, paired_at')
      .eq('id', id)
      .maybeSingle();
    if (!data) return setNotFound(true);
    setKiosk(data as Kiosk);
    const { data: mode } = await supabase.from('kiosks').select('login_mode').eq('id', id).maybeSingle();
    setLoginMode((mode?.login_mode as LoginMode | undefined) ?? null);
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  if (notFound) {
    return (
      <Page>
        <Message text="This kiosk doesn't exist." />
      </Page>
    );
  }
  if (!kiosk) return <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />;

  return (
    <Page>
      <Stack.Screen options={{ title: kiosk.name }} />

      <Card>
        <Text style={styles.name}>{kiosk.name}</Text>
        {kiosk.location ? <Text style={styles.sub}>{kiosk.location}</Text> : null}
        <Text style={styles.sub}>
          {kiosk.last_seen_at ? `Last seen ${when(kiosk.last_seen_at)}` : 'Never connected'}
          {kiosk.app_version ? ` · app ${kiosk.app_version}` : ''}
        </Text>
        {!kiosk.is_enabled ? (
          <View style={{ marginTop: 8 }}>
            <Badge text="Switched off" />
          </View>
        ) : null}
      </Card>

      <OperatorCard kiosk={kiosk} onSaved={load} />
      <PairCard kiosk={kiosk} onPaired={load} />
      <DetailsCard kiosk={kiosk} onSaved={load} />
      <PinCard kiosk={kiosk} onSaved={load} />
      {loginMode ? <LoginModeCard kiosk={kiosk} mode={loginMode} onSaved={load} /> : null}
      <EnableCard kiosk={kiosk} onSaved={load} />
    </Page>
  );
}

// ---- Pair a kiosk phone ------------------------------------------------------
// Makes a one-time 8-digit code (valid 10 minutes). Typing it on the kiosk phone
// registers that phone as this kiosk. A new pairing replaces the old phone.
function PairCard({ kiosk, onPaired }: { kiosk: Kiosk; onPaired: () => void }) {
  const [code, setCode] = useState<{ value: string; expires: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pairedAtStart] = useState(kiosk.paired_at);

  // While a code is showing: tick the countdown, and check every 5 s if the phone has paired.
  useEffect(() => {
    if (!code) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const check = setInterval(onPaired, 5000);
    return () => {
      clearInterval(tick);
      clearInterval(check);
    };
  }, [code, onPaired]);

  // The phone paired (paired_at changed): hide the code.
  useEffect(() => {
    if (code && kiosk.paired_at && kiosk.paired_at !== pairedAtStart) setCode(null);
  }, [kiosk.paired_at, code, pairedAtStart]);

  async function makeCode() {
    if (kiosk.auth_user_id) {
      const ok = await confirm(
        'Pair a new phone?',
        'The phone that is paired now will stop working as this kiosk once the new phone uses the code.',
        'Make code',
      );
      if (!ok) return;
    }
    setBusy(true);
    setError(null);
    const { data, error } = await supabase.rpc('create_kiosk_pair_code', { p_kiosk_id: kiosk.id });
    setBusy(false);
    if (error) return setError(error.message);
    setNow(Date.now());
    setCode({ value: String(data), expires: Date.now() + 10 * 60 * 1000 });
  }

  const secondsLeft = code ? Math.max(0, Math.round((code.expires - now) / 1000)) : 0;
  const expired = code !== null && secondsLeft === 0;

  return (
    <Card title="Kiosk phone">
      <Text style={styles.help}>
        {kiosk.auth_user_id && kiosk.paired_at
          ? `A phone was paired on ${when(kiosk.paired_at)}.`
          : 'No phone paired yet. Make a code, then type it on the kiosk phone when the kiosk app asks for it.'}
      </Text>
      {kiosk.auth_user_id ? null : <Badge text="Not paired" tone="danger" />}

      {code && !expired ? (
        <>
          <Text style={styles.code}>
            {code.value.slice(0, 4)} {code.value.slice(4)}
          </Text>
          <Text style={styles.codeNote}>
            Type this on the kiosk phone. Valid for {Math.floor(secondsLeft / 60)}:
            {String(secondsLeft % 60).padStart(2, '0')} more. Works once.
          </Text>
        </>
      ) : null}
      {expired ? <Message text="The code expired. Make a new one." /> : null}
      <Message text={error} />
      {code && !expired ? null : (
        <Button
          title={kiosk.auth_user_id ? 'Pair a new phone' : 'Make pairing code'}
          variant={kiosk.auth_user_id ? 'secondary' : 'primary'}
          onPress={makeCode}
          busy={busy}
        />
      )}
    </Card>
  );
}

// ---- Which zone looks after this kiosk -------------------------------------
function OperatorCard({ kiosk, onSaved }: { kiosk: Kiosk; onSaved: () => void }) {
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  async function onChange(operatorId: string | null) {
    if (operatorId === kiosk.operator_id) return;
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc('set_kiosk_operator', {
      p_kiosk_id: kiosk.id,
      p_operator_id: operatorId,
    });
    setBusy(false);
    if (error) return setMsg({ text: error.message, ok: false });
    setMsg({ text: 'Saved.', ok: true });
    onSaved();
  }

  return (
    <Card title="Campus">
      <Text style={styles.help}>Only this campus (and super users) will see this kiosk.</Text>
      <OperatorSelect
        label="Campus"
        value={kiosk.operator_id}
        onChange={onChange}
        noneLabel="No campus"
        operatorsOnly
        activeOnly
      />
      {busy ? <ActivityIndicator color={colors.primary} style={{ marginTop: 10 }} /> : null}
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
    </Card>
  );
}

// ---- Name and location -------------------------------------------------
function DetailsCard({ kiosk, onSaved }: { kiosk: Kiosk; onSaved: () => void }) {
  const [name, setName] = useState(kiosk.name);
  const [location, setLocation] = useState(kiosk.location ?? '');
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = name.trim() !== kiosk.name || location.trim() !== (kiosk.location ?? '');

  async function onSave() {
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc('update_kiosk', {
      p_kiosk_id: kiosk.id,
      p_name: name,
      p_location: location,
    });
    setBusy(false);
    if (error) return setMsg({ text: error.message, ok: false });
    setMsg({ text: 'Saved.', ok: true });
    onSaved();
  }

  return (
    <Card title="Details">
      <Field label="Kiosk name" value={name} onChangeText={setName} editable={!busy} />
      <Field label="Location (optional)" value={location} onChangeText={setLocation} editable={!busy} />
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
      <Button title="Save details" onPress={onSave} disabled={!changed || !name.trim()} busy={busy} />
    </Card>
  );
}

// ---- Unlock PIN ---------------------------------------------------------
// The PIN is sent to the server once and stored there only as a hash.
// Nobody (not even super users) can see it again, only replace it.
function PinCard({ kiosk, onSaved }: { kiosk: Kiosk; onSaved: () => void }) {
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const valid = /^[0-9]{6,8}$/.test(pin); // same rule as set_kiosk_pin (6 to 8 since 2026-12-05)
  const mismatch = pin2.length > 0 && pin2 !== pin;

  async function onSave() {
    if (!valid || pin !== pin2) return;
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc('set_kiosk_pin', { p_kiosk_id: kiosk.id, p_pin: pin });
    setBusy(false);
    if (error) return setMsg({ text: error.message, ok: false });
    setPin('');
    setPin2('');
    setMsg({ text: 'PIN saved. Write it down somewhere safe: it can\'t be shown again.', ok: true });
    onSaved();
  }

  return (
    <Card title="Unlock PIN">
      <Text style={styles.help}>
        {kiosk.pin_set_at
          ? `A PIN was set on ${when(kiosk.pin_set_at)}. It can't be shown, but you can replace it.`
          : 'No PIN yet. Set one before this kiosk is locked, or it can\'t be unlocked.'}
      </Text>
      {!kiosk.pin_set_at ? <Badge text="No PIN" tone="danger" /> : null}
      <Field
        label="New PIN (6 to 8 digits)"
        value={pin}
        onChangeText={(t) => setPin(t.replace(/[^0-9]/g, ''))}
        keyboardType="number-pad"
        inputMode="numeric"
        secureTextEntry
        maxLength={8}
        editable={!busy}
      />
      <Field
        label="Type the PIN again"
        value={pin2}
        onChangeText={(t) => setPin2(t.replace(/[^0-9]/g, ''))}
        keyboardType="number-pad"
        inputMode="numeric"
        secureTextEntry
        maxLength={8}
        editable={!busy}
        onSubmitEditing={onSave}
      />
      {mismatch ? <Message text="The two PINs don't match." /> : null}
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
      <Button
        title={kiosk.pin_set_at ? 'Change PIN' : 'Set PIN'}
        onPress={onSave}
        disabled={!valid || pin !== pin2}
        busy={busy}
      />
    </Card>
  );
}

// ---- How students log in (card login, 2026-12-12) ----------------------------
// The kiosk picks up a change within a minute. "ID only" is the old way: choosing it again
// switches card login off completely.
function LoginModeCard({ kiosk, mode, onSaved }: { kiosk: Kiosk; mode: LoginMode; onSaved: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  async function choose(next: LoginMode) {
    setOpen(false);
    if (next === mode || busy) return;
    if (next === 'card') {
      const ok = await confirm(
        'Card only?',
        `${kiosk.name}: students without a card won't be able to log in on this kiosk. The kiosk phone needs NFC and the newest kiosk app.`,
        'Card only',
      );
      if (!ok) return;
    }
    setBusy(true);
    setError(null);
    const { error } = await supabase.rpc('set_kiosk_login_mode', { p_kiosk_id: kiosk.id, p_mode: next });
    setBusy(false);
    if (error) return setError(error.message);
    onSaved();
  }

  const current = LOGIN_MODES.find((m) => m.mode === mode) ?? LOGIN_MODES[0];
  return (
    <Card title="How students log in">
      {/* The closed box shows the current choice (ID only for every kiosk at first); tap to open */}
      <Pressable onPress={() => !busy && setOpen(!open)} style={styles.select}>
        <Text style={styles.selectValue}>{current.title}</Text>
        {busy ? <ActivityIndicator color={colors.primary} /> : <Text style={styles.selectArrow}>{open ? '▲' : '▼'}</Text>}
      </Pressable>
      {open ? (
        <View style={styles.dropdown}>
          {LOGIN_MODES.map((m, i) => (
            <Pressable
              key={m.mode}
              onPress={() => choose(m.mode)}
              style={({ pressed }) => [
                styles.option,
                i > 0 && styles.optionBorder,
                (pressed || m.mode === mode) && styles.optionActive,
              ]}>
              <Text style={styles.optionText}>{m.title}</Text>
              {m.mode === mode ? <Text style={styles.tick}>✓</Text> : null}
            </Pressable>
          ))}
        </View>
      ) : null}
      <Text style={[styles.help, { marginTop: 8 }]}>
        {current.help} Changes reach the kiosk within a minute.
      </Text>
      <Message text={error} />
    </Card>
  );
}

// ---- Switch off / on ----------------------------------------------------
function EnableCard({ kiosk, onSaved }: { kiosk: Kiosk; onSaved: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function toggle() {
    if (kiosk.is_enabled) {
      const ok = await confirm(
        'Switch off this kiosk?',
        `${kiosk.name}: students won't be able to log in on it until it's switched back on. Its call history is kept.`,
        'Switch off',
      );
      if (!ok) return;
    }
    setBusy(true);
    setError(null);
    const { error } = await supabase.rpc('set_kiosk_enabled', {
      p_kiosk_id: kiosk.id,
      p_enabled: !kiosk.is_enabled,
    });
    setBusy(false);
    if (error) return setError(error.message);
    onSaved();
  }

  return (
    <Card title={kiosk.is_enabled ? 'Switch off' : 'Switched off'}>
      <Text style={styles.help}>
        {kiosk.is_enabled
          ? 'Use this for a kiosk that is broken, lost or no longer used. Kiosks are never deleted, so old calls still show where they were made.'
          : 'Students can\'t log in on this kiosk.'}
      </Text>
      <Message text={error} />
      <Button
        title={kiosk.is_enabled ? 'Switch off this kiosk' : 'Switch back on'}
        variant={kiosk.is_enabled ? 'danger' : 'secondary'}
        onPress={toggle}
        busy={busy}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  name: { fontSize: 20, fontWeight: '700', color: colors.text },
  sub: { fontSize: 14, color: colors.muted, marginTop: 4 },
  help: { fontSize: 14, color: colors.muted, marginBottom: 8 },
  code: { fontSize: 40, fontWeight: '800', letterSpacing: 4, color: colors.primary, textAlign: 'center', marginTop: 12 },
  codeNote: { fontSize: 14, color: colors.muted, textAlign: 'center', marginTop: 4 },
  // Drop-down (same look as components/OperatorSelect.tsx)
  select: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: '#fff',
  },
  selectValue: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.text },
  selectArrow: { fontSize: 12, color: colors.muted },
  dropdown: {
    marginTop: 6,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    backgroundColor: colors.card,
    overflow: 'hidden',
  },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
  optionBorder: { borderTopWidth: 1, borderTopColor: colors.border },
  optionActive: { backgroundColor: '#f0f4ff' },
  optionText: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.text },
  tick: { fontSize: 16, fontWeight: '800', color: colors.primary },
});
