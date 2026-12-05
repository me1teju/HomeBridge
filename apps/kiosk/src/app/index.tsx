import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
// Scrolls the tapped text box above the on-screen keyboard (Android and iPhone),
// the same as the parent app's screens.
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { SecretTap } from '@/components/Lockdown';
import { Button, Message } from '@/components/ui';
import { useKiosk } from '@/lib/kiosk';
import { useSession } from '@/lib/session';
import { colors, radius } from '@/lib/theme';
import { versionText } from '@/lib/version';

// Student login: ID only (the server checks it's real, not blocked, and that this is a registered kiosk).
export default function LoginScreen() {
  const { status } = useKiosk();
  const { login, endedMessage } = useSession();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onLogin() {
    if (!code.trim() || busy) return;
    setBusy(true);
    setError(null);
    const err = await login(code);
    setBusy(false);
    if (err) setError(err);
    else setCode(''); // the layout then opens the contacts screen
  }

  return (
    <KeyboardAwareScrollView
      style={styles.outer}
      contentContainerStyle={styles.screen}
      keyboardShouldPersistTaps="handled"
      bottomOffset={60}>
      <View style={styles.card}>
        {/* 5 quick taps on the title: operator unlock PIN pad */}
        <SecretTap>
          <Text style={styles.brand}>Hello Bheta</Text>
        </SecretTap>
        <Text style={styles.title}>Call your family</Text>
        <Text style={styles.label}>Type your student ID</Text>
        <TextInput
          style={styles.input}
          value={code}
          onChangeText={(t) => setCode(t.toUpperCase().replace(/[^A-Z0-9-]/g, ''))}
          autoCapitalize="characters"
          autoCorrect={false}
          autoFocus
          maxLength={20}
          editable={!busy}
          onSubmitEditing={onLogin}
        />
        <Message text={error ?? (code ? null : endedMessage)} />
        <Button title="Log in" onPress={onLogin} disabled={!code.trim()} busy={busy} />
      </View>
      {status.state === 'ready' ? <Text style={styles.kiosk}>{status.kioskName}</Text> : null}
      <Text style={styles.version}>{versionText()}</Text>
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
  brand: { fontSize: 16, fontWeight: '800', color: colors.primary, letterSpacing: 1 },
  title: { fontSize: 30, fontWeight: '800', color: colors.text, marginTop: 4 },
  label: { fontSize: 16, fontWeight: '600', color: colors.muted, marginTop: 24, marginBottom: 8 },
  input: {
    borderWidth: 2,
    borderColor: colors.primary,
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: 16,
    fontSize: 30,
    fontWeight: '800',
    letterSpacing: 2,
    textAlign: 'center',
    color: colors.text,
    backgroundColor: '#fff',
  },
  kiosk: { marginTop: 16, fontSize: 13, color: colors.muted },
  version: { fontSize: 12, color: colors.muted, marginTop: 6 },
});
