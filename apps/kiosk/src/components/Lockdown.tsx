// Kiosk lockdown screens (Phase 8):
//  • SecretTap: wrap a title with it; 5 quick taps open the PIN pad.
//  • LockdownOverlays: the PIN pad, and the "unlocked for maintenance" bar
//    with Wi-Fi, Settings, Lock again and Remove kiosk setup.
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '@/components/ui';
import { confirm } from '@/lib/confirm';
import { useLockdown } from '@/lib/lockdown';
import { colors } from '@/lib/theme';

// No visual feedback on purpose: students shouldn't notice it.
export function SecretTap({ children }: { children: ReactNode }) {
  const { secretTap } = useLockdown();
  return (
    <Pressable onPress={secretTap} android_disableSound>
      {children}
    </Pressable>
  );
}

// Only on a kiosk phone that has never been paired (lib/lockdown.tsx, PAIRED_KEY):
// lets the person setting it up connect to Wi-Fi without a PIN.
export function SetupWifiButton() {
  const { setupWifi, openSetupWifi } = useLockdown();
  if (!setupWifi) return null;
  return (
    <View style={{ width: '100%', maxWidth: 260, alignSelf: 'center', marginTop: 12 }}>
      <Button title="Connect to Wi-Fi" variant="secondary" onPress={openSetupWifi} />
    </View>
  );
}

export function LockdownOverlays() {
  const { pinPadOpen, maintenance } = useLockdown();
  return (
    <>
      {maintenance ? <MaintenanceBar /> : null}
      {pinPadOpen ? <PinPad /> : null}
    </>
  );
}

function PinPad() {
  const { tryPin, closePinPad } = useLockdown();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onOk() {
    if (pin.length < 4 || busy) return;
    setBusy(true);
    const err = await tryPin(pin);
    setBusy(false);
    setPin('');
    setError(err);
  }

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', 'OK'];
  return (
    <View style={styles.back}>
      <View style={styles.pad}>
        <Text style={styles.title}>Operator unlock</Text>
        <Text style={styles.sub}>Type this kiosk's unlock PIN.</Text>
        <Text style={styles.dots}>{pin.length ? '●'.repeat(pin.length) : ' '}</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.keys}>
          {keys.map((k) => (
            <Pressable
              key={k}
              disabled={busy}
              onPress={() => {
                setError(null);
                if (k === 'C') setPin('');
                else if (k === 'OK') onOk();
                else if (pin.length < 8) setPin(pin + k);
              }}
              style={({ pressed }) => [styles.key, k === 'OK' && styles.keyOk, pressed && { opacity: 0.6 }]}>
              <Text style={[styles.keyText, k === 'OK' && { color: '#fff' }]}>{k}</Text>
            </Pressable>
          ))}
        </View>
        <Pressable onPress={closePinPad} style={styles.cancel}>
          <Text style={styles.cancelText}>Cancel</Text>
        </Pressable>
      </View>
    </View>
  );
}

function MaintenanceBar() {
  const { kioskPhone, lockAgain, openSettings, removeKioskSetup } = useLockdown();
  const [more, setMore] = useState(false);

  async function onRemove() {
    const ok = await confirm(
      'Remove kiosk setup?',
      'This phone stops being a kiosk: no more lockdown, and it will not start Hello Bheta by itself. ' +
        'To make it a kiosk again, it must be factory reset and set up again (see docs/kiosk-setup.md).',
      'Remove',
    );
    if (ok) await removeKioskSetup();
  }

  return (
    <SafeAreaView edges={['top']} style={styles.bar}>
      <Text style={styles.barTitle}>
        Unlocked for maintenance{kioskPhone ? '' : ' (this phone is not set up as a kiosk)'}
      </Text>
      <View style={styles.barRow}>
        <BarButton title="Lock again" strong onPress={lockAgain} />
        {kioskPhone ? <BarButton title="Wi-Fi" onPress={() => openSettings('wifi')} /> : null}
        {kioskPhone ? <BarButton title="Settings" onPress={() => openSettings('settings')} /> : null}
        {kioskPhone ? <BarButton title={more ? 'Less' : 'More'} onPress={() => setMore(!more)} /> : null}
      </View>
      {more ? (
        <View style={styles.barRow}>
          <BarButton title="Remove kiosk setup" danger onPress={onRemove} />
        </View>
      ) : null}
    </SafeAreaView>
  );
}

function BarButton({
  title,
  onPress,
  strong,
  danger,
}: {
  title: string;
  onPress: () => void;
  strong?: boolean;
  danger?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.barButton,
        strong && { backgroundColor: '#fff' },
        danger && { backgroundColor: colors.danger },
        pressed && { opacity: 0.7 },
      ]}>
      <Text style={[styles.barButtonText, strong && { color: '#7a5b00' }]}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  back: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(27, 42, 65, 0.7)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  pad: { backgroundColor: colors.card, borderRadius: 18, padding: 22, width: '100%', maxWidth: 360, alignItems: 'center' },
  title: { fontSize: 22, fontWeight: '800', color: colors.text },
  sub: { fontSize: 14, color: colors.muted, marginTop: 4 },
  dots: { fontSize: 28, letterSpacing: 6, color: colors.text, marginVertical: 12, minHeight: 36 },
  error: { color: colors.danger, fontSize: 14, textAlign: 'center', marginBottom: 8 },
  keys: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 },
  key: {
    width: 76,
    height: 60,
    borderRadius: 12,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyOk: { backgroundColor: colors.primary },
  keyText: { fontSize: 22, fontWeight: '700', color: colors.text },
  cancel: { marginTop: 14, padding: 8 },
  cancelText: { fontSize: 16, fontWeight: '700', color: colors.muted },
  bar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    backgroundColor: '#b7791f',
    paddingHorizontal: 12,
    paddingBottom: 10,
    paddingTop: 6,
    gap: 8,
  },
  barTitle: { color: '#fff', fontWeight: '800', fontSize: 15 },
  barRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  barButton: { backgroundColor: 'rgba(255,255,255,0.25)', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18 },
  barButtonText: { color: '#fff', fontWeight: '700', fontSize: 14 },
});
