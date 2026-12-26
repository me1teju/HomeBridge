import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
// Scrolls the tapped text box above the on-screen keyboard (Android and iPhone),
// the same as the parent app's screens.
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { SetupWifiButton } from '@/components/Lockdown';
import { DigitEntry } from '@/components/DigitEntry';
import { Button, Message } from '@/components/ui';
import { usePanelConnected } from '@/lib/panel';
import { usePanelKeys } from '@/lib/panelKeys';
import { useKiosk } from '@/lib/kiosk';
import { colors, radius } from '@/lib/theme';

// First start only: a super user makes an 8-digit pairing code in the Super app
// (Kiosks → the kiosk → "Make pairing code") and types it here.
export default function SetupScreen() {
  const { pair } = useKiosk();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pi front panel: the code is put in with the buttons.
  const panel = usePanelConnected();

  async function onRegister(entered = code) {
    if (entered.length !== 8 || busy) return;
    setBusy(true);
    setError(null);
    const err = await pair(entered);
    setBusy(false);
    if (err) setError(err);
    // On success the app switches to the student login screen by itself.
  }

  return (
    <KeyboardAwareScrollView
      style={styles.outer}
      contentContainerStyle={styles.screen}
      keyboardShouldPersistTaps="handled"
      bottomOffset={60}>
      <View style={styles.card}>
        <Text style={styles.title}>Set up this kiosk</Text>
        <Text style={styles.help}>
          Ask a super user to open this kiosk in the Super app and tap "Make pairing code". Type the 8-digit code
          below.
        </Text>
        {panel ? (
          <DigitEntry length={8} busy={busy} onDone={onRegister} useKeys={usePanelKeys} />
        ) : (
          <TextInput
            style={styles.input}
            value={code.length > 4 ? `${code.slice(0, 4)} ${code.slice(4)}` : code}
            onChangeText={(t) => setCode(t.replace(/[^0-9]/g, '').slice(0, 8))}
            placeholder="0000 0000"
            placeholderTextColor={colors.border}
            keyboardType="number-pad"
            inputMode="numeric"
            maxLength={9}
            autoFocus
            editable={!busy}
            onSubmitEditing={() => onRegister()}
          />
        )}
        <Message text={error} />
        {panel ? null : (
          <Button title="Register this kiosk" onPress={() => onRegister()} disabled={code.length !== 8} busy={busy} />
        )}
        <SetupWifiButton />
      </View>
    </KeyboardAwareScrollView>
  );
}

const styles = StyleSheet.create({
  outer: { flex: 1, backgroundColor: colors.background },
  screen: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  card: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 28,
  },
  title: { fontSize: 28, fontWeight: '800', color: colors.text },
  help: { fontSize: 16, color: colors.muted, marginTop: 8, marginBottom: 20, lineHeight: 22 },
  input: {
    borderWidth: 2,
    borderColor: colors.primary,
    borderRadius: 12,
    paddingVertical: 16,
    fontSize: 36,
    fontWeight: '800',
    letterSpacing: 6,
    textAlign: 'center',
    color: colors.text,
    backgroundColor: '#fff',
  },
});
