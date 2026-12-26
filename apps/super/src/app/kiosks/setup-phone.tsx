import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Button, Card, Message, Page } from '@/components/ui';
import { KIOSK_APP, runKioskSetup, STEPS, type StepId, type StepStatus } from '@/lib/kioskSetup';
import { colors } from '@/lib/theme';
import { KioskSetup } from '../../../modules/kiosk-setup';

// "Set up kiosk phone" (2026-12-18): turns a factory-reset phone into a kiosk over a USB-C
// cable, with no laptop and no Bugjaeger. Steps and messages: lib/kioskSetup.ts.

type Row = { status: StepStatus; note?: string };
const FRESH: Record<StepId, Row> = Object.fromEntries(STEPS.map((s) => [s.id, { status: 'waiting' }])) as Record<StepId, Row>;

function mb(bytes: number) {
  return Math.round(bytes / (1024 * 1024));
}

export default function SetupKioskPhoneScreen() {
  const [rows, setRows] = useState<Record<StepId, Row>>(FRESH);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; internet?: boolean } | null>(null);
  const [allowHint, setAllowHint] = useState(false);
  const alive = useRef(true);

  const supported = !!KioskSetup && KioskSetup.isSupported();

  // Download and install progress, and the "tap Allow on the kiosk phone" moment.
  useEffect(() => {
    if (!KioskSetup) return;
    const sub = KioskSetup.addListener('onProgress', (e) => {
      if (e.stage === 'allow') return setAllowHint(true);
      const pct = e.total > 0 ? Math.floor((e.done * 100) / e.total) : null;
      const note =
        e.stage === 'download'
          ? `Downloading… ${pct !== null ? `${pct}% of ${mb(e.total)} MB` : `${mb(e.done)} MB`}`
          : `Sending the app… ${pct ?? 0}%`;
      setRows((r) => ({ ...r, [e.stage]: { status: 'working', note } }));
    });
    return () => sub.remove();
  }, []);

  // Leaving the screen stops a running setup and lets go of the cable.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      KioskSetup?.keepScreenOn(false);
      KioskSetup?.disconnect().catch(() => {});
    };
  }, []);

  async function start() {
    if (running || !KioskSetup) return;
    setRows(FRESH);
    setResult(null);
    setAllowHint(false);
    setRunning(true);
    KioskSetup.keepScreenOn(true);
    const outcome = await runKioskSetup(
      (id, status, note) => {
        if (!alive.current) return;
        if (id !== 'connect' || status !== 'working') setAllowHint(false);
        setRows((r) => ({ ...r, [id]: { status, note } }));
      },
      () => {},
    );
    KioskSetup.keepScreenOn(false);
    if (!alive.current) return;
    setRunning(false);
    setAllowHint(false);
    setResult(
      outcome.ok
        ? { ok: true, text: `${outcome.model} is now a kiosk phone.`, internet: outcome.internet }
        : { ok: false, text: outcome.error },
    );
  }

  async function stop() {
    await KioskSetup?.disconnect();
  }

  if (!supported) {
    return (
      <Page>
        <Card title="Set up a kiosk phone">
          <Message
            text={
              KioskSetup
                ? "This phone can't control another phone over a cable. Use another phone, or the laptop way (docs/kiosk-setup.md)."
                : 'This needs the newest Super app. Install it, then open this screen again.'
            }
          />
        </Card>
      </Page>
    );
  }

  return (
    <Page>
      <Card title="1. On the kiosk phone, first">
        <Text style={styles.line}>• Factory reset it. During setup, connect to Wi-Fi and skip the Google account (no accounts at all).</Text>
        <Text style={styles.line}>• Settings → About phone → tap Build number 7 times.</Text>
        <Text style={styles.line}>• Settings → System → Developer options → turn on USB debugging.</Text>
        <Text style={styles.line}>• Connect the two phones with a USB-C cable. Keep this screen open.</Text>
        <Text style={styles.small}>Installs the {KIOSK_APP.label}. The first time, this phone downloads it (about 160 MB, use Wi-Fi).</Text>
      </Card>

      <Card title="2. Set it up">
        {STEPS.map((s) => (
          <StepRow key={s.id} title={s.title} row={rows[s.id]} />
        ))}
        {allowHint ? (
          <View style={styles.allow}>
            <MaterialIcons name="touch-app" size={22} color={colors.primary} />
            <Text style={styles.allowText}>
              On the kiosk phone: tick "Always allow from this computer" and tap Allow.
            </Text>
          </View>
        ) : null}
        <View style={{ height: 12 }} />
        {running ? (
          <Button title="Stop" variant="secondary" onPress={stop} />
        ) : (
          <Button title={result && !result.ok ? 'Try again' : 'Start'} onPress={start} />
        )}
        {result && !result.ok ? <Message text={result.text} /> : null}
      </Card>

      {result?.ok ? (
        <Card title="3. Done: finish on the kiosk phone">
          <Message text={result.text} kind="success" />
          {result.internet === false ? (
            <Message text="It has no internet. Connect it to Wi-Fi BEFORE opening the kiosk app, or it locks itself before it can be paired." />
          ) : null}
          <Text style={styles.line}>• Unplug the cable.</Text>
          <Text style={styles.line}>• Check the Wi-Fi icon, then open Hello Bheta Kiosk. It locks the phone at once.</Text>
          <Text style={styles.line}>• Kiosks → the kiosk → Kiosk phone → Make pairing code, and type it on the kiosk.</Text>
          <Text style={styles.line}>• Set its Unlock PIN on the same page, then test it (5 taps on the kiosk's title).</Text>
          <View style={{ height: 12 }} />
          <Button title="Go to Kiosks" variant="secondary" onPress={() => router.back()} />
          <View style={{ height: 8 }} />
          <Button title="Set up another phone" variant="link" onPress={() => (setRows(FRESH), setResult(null))} />
        </Card>
      ) : null}
    </Page>
  );
}

function StepRow({ title, row }: { title: string; row: Row }) {
  const icon =
    row.status === 'done'
      ? { name: 'check-circle' as const, color: colors.success }
      : row.status === 'failed'
        ? { name: 'error' as const, color: colors.danger }
        : row.status === 'warning'
          ? { name: 'warning' as const, color: '#b26a00' }
          : { name: 'radio-button-unchecked' as const, color: colors.border };
  return (
    <View style={styles.step}>
      <View style={styles.icon}>
        {row.status === 'working' ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <MaterialIcons name={icon.name} size={22} color={icon.color} />
        )}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[styles.stepTitle, row.status === 'waiting' && { color: colors.muted }]}>{title}</Text>
        {row.note ? (
          <Text style={[styles.stepNote, row.status === 'failed' && { color: colors.danger }]}>{row.note}</Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { fontSize: 15, color: colors.text, marginBottom: 6, lineHeight: 21 },
  small: { fontSize: 13, color: colors.muted, marginTop: 4 },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 8 },
  icon: { width: 24, alignItems: 'center', paddingTop: 1 },
  stepTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  stepNote: { fontSize: 13, color: colors.muted, marginTop: 2 },
  allow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
    padding: 10,
    borderRadius: 10,
    backgroundColor: '#e8eefc',
  },
  allowText: { flex: 1, fontSize: 14, fontWeight: '600', color: colors.primary },
});
