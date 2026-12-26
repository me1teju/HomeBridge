// Raspberry Pi only (phones: PiService.native.tsx).
//  • "Out of order" when the Pi's front panel has been missing for 5 seconds.
//  • The hidden service button → unlock PIN → service screen.
import Constants from 'expo-constants';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { DigitEntry } from '@/components/DigitEntry';
import { useKiosk } from '@/lib/kiosk';
import { useLockdown } from '@/lib/lockdown';
import { onPanelKey, onServiceKey, panelRequired, restartKiosk, usePanelConnected } from '@/lib/panel';
import { useOverlayKeys, useOverlayMenu } from '@/lib/panelKeys';
import { colors } from '@/lib/theme';

const PANEL_WAIT_MS = 5000; // the same wait as lib/cardReader.ts before the card counts as gone
const IDLE_CLOSE_MS = 2 * 60 * 1000; // an operator who walks away must not leave it open

export function PiService() {
  const connected = usePanelConnected();
  const [missing, setMissing] = useState(false);
  const [step, setStep] = useState<'closed' | 'pin' | 'menu' | 'pair'>('closed');
  const { lockAgain } = useLockdown();

  useEffect(() => {
    if (connected || !panelRequired) return setMissing(false);
    const t = setTimeout(() => setMissing(true), PANEL_WAIT_MS);
    return () => clearTimeout(t);
  }, [connected]);

  function close() {
    setStep('closed');
    lockAgain();
  }

  useEffect(() => onServiceKey(() => (step === 'closed' ? setStep('pin') : close())));

  const open = step !== 'closed';
  useEffect(() => {
    if (!open) return;
    let timer = setTimeout(close, IDLE_CLOSE_MS);
    const stop = onPanelKey(() => {
      clearTimeout(timer);
      timer = setTimeout(close, IDLE_CLOSE_MS);
    }, true);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [open]);

  if (missing) {
    return (
      <View style={styles.back}>
        <Text style={styles.big}>Out of order</Text>
        <Text style={styles.text}>Please tell the operator.</Text>
      </View>
    );
  }
  if (step === 'closed') return null;
  return (
    <View style={styles.back}>
      {step === 'pin' ? (
        <Pin onUnlocked={() => setStep('menu')} onCancel={close} />
      ) : step === 'menu' ? (
        <Menu onPair={() => setStep('pair')} onClose={close} />
      ) : (
        <Pair onDone={() => setStep('menu')} />
      )}
    </View>
  );
}

function Pin({ onUnlocked, onCancel }: { onUnlocked: () => void; onCancel: () => void }) {
  const { tryPin } = useLockdown();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0); // a new, empty entry after a wrong PIN

  async function check(pin: string) {
    setBusy(true);
    const err = await tryPin(pin);
    setBusy(false);
    if (!err) return onUnlocked();
    setError(err);
    setRound((r) => r + 1);
  }

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Operator PIN</Text>
      <DigitEntry
        key={round}
        length={8}
        minLength={4}
        secret
        busy={busy}
        onDone={check}
        onBackWhenEmpty={onCancel}
        useKeys={useOverlayKeys}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

function Menu({ onPair, onClose }: { onPair: () => void; onClose: () => void }) {
  const { status } = useKiosk();
  const items = [
    { id: 'close', label: 'Close', press: onClose },
    { id: 'pair', label: 'Re-pair kiosk', press: onPair },
    { id: 'reload', label: 'Reload app', press: () => window.location.assign('/') }, // not reload(): that could restart a call
    { id: 'restart', label: 'Restart kiosk', press: restartKiosk },
  ];
  const focus = useOverlayMenu(items, onClose);
  const network = !navigator.onLine ? 'no network' : status.state === 'error' ? "can't reach the server" : 'online';
  const name = status.state === 'ready' || status.state === 'disabled' ? status.kioskName : 'not paired';
  return (
    <View style={styles.card}>
      <Text style={styles.title}>Service</Text>
      <Text style={styles.info}>Kiosk: {name}</Text>
      <Text style={styles.info}>Network: {network}</Text>
      <Text style={styles.info}>
        Version: {Constants.expoConfig?.version ?? '?'} · {process.env.EXPO_PUBLIC_BUILD_ID ?? 'development'}
      </Text>
      {items.map((i) => (
        <Pressable key={i.id} ref={focus(i.id).ref} onPress={i.press} style={[styles.row, focus(i.id).style]}>
          <Text style={styles.rowText}>{i.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Pair({ onDone }: { onDone: () => void }) {
  const { pair } = useKiosk();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(code: string) {
    setBusy(true);
    setError(null);
    const err = await pair(code);
    setBusy(false);
    if (err) setError(err);
    else onDone();
  }

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Re-pair kiosk</Text>
      <Text style={styles.info}>Enter the 8-digit code from the Super app.</Text>
      <DigitEntry length={8} busy={busy} onDone={send} onBackWhenEmpty={onDone} useKeys={useOverlayKeys} />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  back: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 10,
  },
  card: { width: '100%', maxWidth: 460, backgroundColor: colors.card, borderRadius: 16, padding: 24, gap: 10 },
  big: { fontSize: 40, fontWeight: '800', color: colors.danger },
  text: { fontSize: 20, color: colors.muted },
  title: { fontSize: 28, fontWeight: '800', color: colors.text },
  info: { fontSize: 17, color: colors.muted },
  error: { fontSize: 16, color: colors.danger, textAlign: 'center' },
  row: { borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: 16, alignItems: 'center' },
  rowText: { fontSize: 20, fontWeight: '700', color: colors.text },
});
