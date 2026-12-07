import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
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
import { when } from '@/lib/zones';

type Msg = { text: string; ok: boolean } | null;

// Recharge limits (2026-12-07): the two daily limits every campus shares, the alerts that
// still need a look (allow more / keep paused / OK), and who changed the limits.
// Opened from the Home tile and from the alert banner on Home.
export default function RechargeLimitsScreen() {
  const [limits, setLimits] = useState<RechargeLimits | null>(null);
  const [alerts, setAlerts] = useState<LimitAlert[]>([]);
  const [changes, setChanges] = useState<LimitChange[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [l, a, c] = await Promise.all([loadLimits(), loadOpenAlerts(), loadLimitChanges()]);
    setError(l.error ?? a.error ?? c.error);
    setLimits(l.limits);
    setAlerts(a.alerts);
    setChanges(c.changes);
  }, []);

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
      {changes.length > 0 ? (
        <Card title="Recent changes">
          {changes.map((c) => (
            <Text key={c.id} style={styles.change}>
              {when(c.created_at)} · {c.staff_name}: alert {tokens(c.old_notify)} → {tokens(c.new_notify)}, stop{' '}
              {tokens(c.old_stop)} → {tokens(c.new_stop)}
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
    <Card title="Daily limits (same for every campus)">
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

const styles = StyleSheet.create({
  help: { fontSize: 13, color: colors.muted, marginBottom: 10 },
  muted: { fontSize: 13, color: colors.muted, marginTop: 6 },
  change: { fontSize: 13, color: colors.text, paddingVertical: 4 },
  alert: { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 10 },
  alertStopped: { backgroundColor: colors.dangerBg, borderRadius: 10, paddingHorizontal: 10, borderTopWidth: 0, marginBottom: 6 },
  alertText: { fontSize: 15, fontWeight: '700', color: colors.text },
  alertWhen: { fontSize: 12, color: colors.muted, marginTop: 2, marginBottom: 4 },
  row: { flexDirection: 'row', gap: 10 },
});
