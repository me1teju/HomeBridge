import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { Button, Card, Field, Message, Page } from '@/components/ui';
import { confirm } from '@/lib/confirm';
import {
  alertText,
  dismissAlert,
  loadLimitChanges,
  loadLimits,
  loadOpenAlerts,
  saveLimits,
  tokens,
  unlockCampus,
  type LimitAlert,
  type LimitChange,
  type RechargeLimits,
} from '@/lib/rechargeLimits';
import { colors } from '@/lib/theme';
import {
  changeText,
  loadSettingChanges,
  loadTokenSettings,
  parsePrice,
  priceText,
  saveCallPrices,
  saveContactFee,
  type SettingChange,
  type TokenSettings,
} from '@/lib/tokenSettings';
import { when } from '@/lib/zones';

type Msg = { text: string; ok: boolean } | null;

// Token rules (2026-12-07; the file keeps its old name "recharge-limits" so the Home banner and
// push notifications still open it). Everything here is the same for every campus:
//   alerts that still need a look (allow more / keep paused / OK), the two daily recharge limits,
//   the parent contact fee (on/off + amount), call prices (video / audio, Free calls switch),
//   and who changed what. Opened from the Home tile, the alert banner and alert notifications.
export default function RechargeLimitsScreen() {
  const [limits, setLimits] = useState<RechargeLimits | null>(null);
  const [alerts, setAlerts] = useState<LimitAlert[]>([]);
  const [changes, setChanges] = useState<LimitChange[]>([]);
  const [settings, setSettings] = useState<TokenSettings | null>(null);
  const [settingChanges, setSettingChanges] = useState<SettingChange[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [l, a, c, t, tc] = await Promise.all([
      loadLimits(),
      loadOpenAlerts(),
      loadLimitChanges(),
      loadTokenSettings(),
      loadSettingChanges(),
    ]);
    setError(l.error ?? a.error ?? c.error ?? t.error ?? tc.error);
    setLimits(l.limits);
    setAlerts(a.alerts);
    setChanges(c.changes);
    setSettings(t.settings);
    setSettingChanges(tc.changes);
  }, []);

  // Both change logs, newest first.
  const log = [
    ...changes.map((c) => ({
      key: `l${c.id}`,
      at: c.created_at,
      who: c.staff_name,
      text: `Recharge limits: alert ${tokens(c.old_notify)} → ${tokens(c.new_notify)}, stop ${tokens(c.old_stop)} → ${tokens(c.new_stop)}`,
    })),
    ...settingChanges.map((c) => ({ key: `s${c.id}`, at: c.created_at, who: c.staff_name, text: changeText(c) })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 15);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  return (
    <Page>
      <Message text={error} />
      <AlertsCard alerts={alerts} onChanged={load} />
      {limits ? <LimitsCard limits={limits} onSaved={load} /> : null}
      {settings ? <ContactFeeCard settings={settings} onSaved={load} /> : null}
      {settings ? <CallPricesCard settings={settings} onSaved={load} /> : null}
      {log.length > 0 ? (
        <Card title="Recent changes">
          {log.map((c) => (
            <Text key={c.key} style={styles.change}>
              {when(c.at)} · {c.who}: {c.text}
            </Text>
          ))}
        </Card>
      ) : null}
    </Page>
  );
}

// ---- Alerts that still need a look ------------------------------------------
function AlertsCard({ alerts, onChanged }: { alerts: LimitAlert[]; onChanged: () => void }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  async function onUnlock(a: LimitAlert) {
    const ok = await confirm(
      'Allow more recharges?',
      `${a.zone_login_id} · ${a.zone_name} can recharge with no limit for the rest of today. ` +
        'From midnight the normal limit applies again.',
      'Allow',
    );
    if (!ok) return;
    setBusy(a.id);
    setMsg(null);
    const err = await unlockCampus(a.id);
    setBusy(null);
    setMsg(err ? { text: err, ok: false } : { text: `${a.zone_login_id} can recharge again today.`, ok: true });
    onChanged();
  }

  async function onDismiss(a: LimitAlert) {
    if (a.kind === 'stopped') {
      const ok = await confirm(
        'Keep recharges paused?',
        `${a.zone_login_id} stays paused until midnight. You can still allow more from the campus page.`,
        'Keep paused',
      );
      if (!ok) return;
    }
    setBusy(a.id);
    setMsg(null);
    const err = await dismissAlert(a.id);
    setBusy(null);
    if (err) setMsg({ text: err, ok: false });
    onChanged();
  }

  return (
    <Card title="Alerts">
      {alerts.length === 0 ? <Text style={styles.muted}>No alerts. Every campus is within its limits.</Text> : null}
      {alerts.map((a) => (
        <View key={a.id} style={[styles.alert, a.kind === 'stopped' && styles.alertStopped]}>
          <Text style={[styles.alertText, a.kind === 'stopped' && { color: colors.danger }]}>{alertText(a)}</Text>
          <Text style={styles.alertWhen}>{when(a.updated_at)}</Text>
          {a.kind === 'stopped' ? (
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Button title="Allow more today" onPress={() => onUnlock(a)} busy={busy === a.id} />
              </View>
              <View style={{ flex: 1 }}>
                <Button title="Keep paused" variant="secondary" onPress={() => onDismiss(a)} disabled={busy !== null} />
              </View>
            </View>
          ) : (
            <Button title="OK, seen" variant="secondary" onPress={() => onDismiss(a)} busy={busy === a.id} />
          )}
        </View>
      ))}
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
    </Card>
  );
}

// ---- The two limits ------------------------------------------------------------
function LimitsCard({ limits, onSaved }: { limits: RechargeLimits; onSaved: () => void }) {
  const [notify, setNotify] = useState(String(limits.notify_at));
  const [stop, setStop] = useState(String(limits.stop_at));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const n = Number(notify);
  const s = Number(stop);
  const changed = n !== limits.notify_at || s !== limits.stop_at;

  async function onSave() {
    if (!changed || busy) return;
    if (!Number.isInteger(n) || !Number.isInteger(s) || n < 1 || s < 1) {
      return setMsg({ text: 'Enter both limits as whole numbers above 0.', ok: false });
    }
    if (n >= s) return setMsg({ text: 'The alert limit must be lower than the stop limit.', ok: false });
    const ok = await confirm(
      'Change the limits for every campus?',
      `Alert at ${tokens(n)} tokens a day, stop at ${tokens(s)}. This applies at once, also to today's totals.`,
      'Change',
    );
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    const err = await saveLimits(n, s);
    setBusy(false);
    if (err) return setMsg({ text: err, ok: false });
    setMsg({ text: 'Saved.', ok: true });
    onSaved();
  }

  const digits = (t: string) => t.replace(/[^0-9]/g, '').slice(0, 8);

  return (
    <Card title="Daily recharge limits (same for every campus)">
      <Text style={styles.help}>
        Counted per campus from midnight, in tokens (₹1 = 1 token). Undone recharges and super users' recharges don't
        count. Campuses don't see these numbers.
      </Text>
      <Field
        label="1. Alert me when a campus reaches"
        value={notify}
        onChangeText={(t) => setNotify(digits(t))}
        keyboardType="number-pad"
        editable={!busy}
      />
      <Field
        label="2. Stop recharges above (until I allow more)"
        value={stop}
        onChangeText={(t) => setStop(digits(t))}
        keyboardType="number-pad"
        editable={!busy}
        onSubmitEditing={onSave}
      />
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
      <Button title="Save" onPress={onSave} disabled={!changed} busy={busy} />
      {limits.updated_by_name ? (
        <Text style={styles.muted}>
          Last changed by {limits.updated_by_name}, {when(limits.updated_at)}
        </Text>
      ) : null}
    </Card>
  );
}

// ---- Parent contact fee ----------------------------------------------------------
function ContactFeeCard({ settings, onSaved }: { settings: TokenSettings; onSaved: () => void }) {
  const [on, setOn] = useState(settings.contact_fee_on);
  const [fee, setFee] = useState(String(settings.contact_fee));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const n = Number(fee);
  const changed = on !== settings.contact_fee_on || n !== settings.contact_fee;

  async function onSave() {
    if (!changed || busy) return;
    if (!/^\d{1,4}$/.test(fee) || n < 1 || n > 1000) {
      return setMsg({ text: 'The fee must be a whole number from 1 to 1000 tokens.', ok: false });
    }
    const ok = await confirm(
      on ? `Contact fee ${n} tokens, at every campus?` : 'Make parent contacts free at every campus?',
      on
        ? `From now on, adding a contact or changing its number costs ${n} tokens from the student's balance ` +
            '(changing only the name is free; a wrong number can be fixed for free within 5 minutes). ' +
            'Add student and Give card will ask for a recharge in the same step.'
        : 'Adding and changing contacts will cost nothing. Fees already charged stay as they are.',
      'Save',
    );
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    const err = await saveContactFee(on, n);
    setBusy(false);
    if (err) return setMsg({ text: err, ok: false });
    setMsg({ text: 'Saved.', ok: true });
    onSaved();
  }

  return (
    <Card title="Parent contact fee">
      <Text style={styles.help}>
        Charged from the student's tokens when a campus adds a contact or changes its number.
      </Text>
      <View style={styles.switchRow}>
        <Text style={styles.switchLabel}>{on ? 'On: contacts cost tokens' : 'Off: contacts are free'}</Text>
        <Switch
          value={on}
          onValueChange={setOn}
          disabled={busy}
          trackColor={{ true: colors.primary, false: colors.border }}
          thumbColor={colors.card}
        />
      </View>
      {on ? (
        <Field
          label="Fee per contact (tokens)"
          value={fee}
          onChangeText={(t) => setFee(t.replace(/[^0-9]/g, '').slice(0, 4))}
          keyboardType="number-pad"
          editable={!busy}
          onSubmitEditing={onSave}
        />
      ) : null}
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
      <Button title="Save" onPress={onSave} disabled={!changed} busy={busy} />
    </Card>
  );
}

// ---- Call prices --------------------------------------------------------------------
function CallPricesCard({ settings, onSaved }: { settings: TokenSettings; onSaved: () => void }) {
  const [video, setVideo] = useState(priceText(settings.video_rate));
  const [audio, setAudio] = useState(priceText(settings.audio_rate));
  const [free, setFree] = useState(settings.calls_free);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const v = parsePrice(video);
  const a = parsePrice(audio);
  const changed = v !== settings.video_rate || a !== settings.audio_rate || free !== settings.calls_free;

  async function onSave() {
    if (!changed || busy) return;
    if (v === null || a === null) {
      return setMsg({ text: 'Prices must be from 0 to 100 tokens a minute, with at most one decimal (like 2.5).', ok: false });
    }
    const five = (p: number) => (p === 0 ? 'free' : `${priceText(p * 5)} tokens`);
    const ok = await confirm(
      free ? 'Make all calls free, at every campus?' : 'Change call prices at every campus?',
      (free
        ? 'Calls will cost nothing. Students with 0 tokens can also call. Your prices are kept for when Free calls is switched off.'
        : `A 5-minute video call will cost ${five(v)}, a 5-minute audio call ${five(a)}.`) +
        '\nCalls that are already running keep the price they started with.',
      'Save',
    );
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    const err = await saveCallPrices(v, a, free);
    setBusy(false);
    if (err) return setMsg({ text: err, ok: false });
    setMsg({ text: 'Saved. Kiosks show the new prices within 15 seconds.', ok: true });
    onSaved();
  }

  return (
    <Card title="Call prices (tokens a minute)">
      <Text style={styles.help}>
        Each minute is paid at its start. The price is fixed when a call starts. 0 = that kind of call is free.
      </Text>
      <View style={styles.switchRow}>
        <Text style={styles.switchLabel}>{free ? 'Free calls: ON (nobody pays)' : 'Free calls: off'}</Text>
        <Switch
          value={free}
          onValueChange={setFree}
          disabled={busy}
          trackColor={{ true: colors.primary, false: colors.border }}
          thumbColor={colors.card}
        />
      </View>
      <Field
        label="Video call"
        value={video}
        onChangeText={(t) => setVideo(t.replace(/[^0-9.]/g, '').slice(0, 5))}
        keyboardType="decimal-pad"
        editable={!busy}
      />
      <Field
        label="Audio call"
        value={audio}
        onChangeText={(t) => setAudio(t.replace(/[^0-9.]/g, '').slice(0, 5))}
        keyboardType="decimal-pad"
        editable={!busy}
        onSubmitEditing={onSave}
      />
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
      <Button title="Save" onPress={onSave} disabled={!changed} busy={busy} />
    </Card>
  );
}

const styles = StyleSheet.create({
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  switchLabel: { flex: 1, fontSize: 15, fontWeight: '700', color: colors.text },
  help: { fontSize: 13, color: colors.muted, marginBottom: 10 },
  muted: { fontSize: 13, color: colors.muted, marginTop: 6 },
  change: { fontSize: 13, color: colors.text, paddingVertical: 4 },
  alert: { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 10 },
  alertStopped: { backgroundColor: colors.dangerBg, borderRadius: 10, paddingHorizontal: 10, borderTopWidth: 0, marginBottom: 6 },
  alertText: { fontSize: 15, fontWeight: '700', color: colors.text },
  alertWhen: { fontSize: 12, color: colors.muted, marginTop: 2, marginBottom: 4 },
  row: { flexDirection: 'row', gap: 10 },
});
