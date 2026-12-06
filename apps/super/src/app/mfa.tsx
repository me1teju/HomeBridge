import { useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { colors } from '@/lib/theme';

// Second login step for super users (security audit 2026-12-06): the 6-digit code from an
// authenticator app. The first time, the person sets the app up with the key shown here.
// Lost the phone with the authenticator? A developer removes it with SQL
// (docs/decisions.md), then the person sets up a new one at the next login.
export default function MfaScreen() {
  const { mfa, verifyCode, signOut } = useAuth();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!mfa) return null;
  const enrolling = mfa.kind === 'enroll';
  const canSubmit = code.replace(/\D/g, '').length === 6;

  async function onSubmit() {
    if (!canSubmit || busy) return;
    setBusy(true);
    setError(null);
    const message = await verifyCode(code);
    setBusy(false);
    if (message) setError(message);
    // On success, the layout switches to the home screen by itself.
  }

  async function openAuthenticator() {
    if (mfa?.kind !== 'enroll') return;
    try {
      await Linking.openURL(mfa.uri);
    } catch {
      setError('No authenticator app found on this phone. Install one, or type the key into it by hand.');
    }
  }

  return (
    <CardScreen>
      <Title subtitle={enrolling ? 'One-time setup' : 'Second step'}>Authenticator code</Title>

      {enrolling ? (
        <>
          <Text style={styles.text}>
            Super users need a code from an authenticator app (for example Google Authenticator or Microsoft
            Authenticator) every time they log in. Set it up once:
          </Text>
          <Text style={styles.text}>1. Install an authenticator app on your phone.</Text>
          <Text style={styles.text}>
            2. Tap "Open authenticator app", or in the app choose "Enter a setup key" and type this key:
          </Text>
          <View style={styles.keyBox}>
            <Text selectable style={styles.key}>
              {mfa.secret.replace(/(.{4})/g, '$1 ').trim()}
            </Text>
          </View>
          <Button variant="secondary" title="Open authenticator app" onPress={openAuthenticator} />
          <Text style={styles.text}>3. Type the 6-digit code the app shows for "Hello Bheta".</Text>
        </>
      ) : (
        <Text style={styles.text}>Open your authenticator app and type the 6-digit code for Hello Bheta.</Text>
      )}

      <Field
        label="6-digit code"
        value={code}
        onChangeText={setCode}
        placeholder="123456"
        keyboardType="number-pad"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={7}
        editable={!busy}
        onSubmitEditing={onSubmit}
      />

      <Message text={error} />

      <Button title={enrolling ? 'Finish setup' : 'Continue'} onPress={onSubmit} disabled={!canSubmit} busy={busy} />
      <Button variant="link" title="Use a different account" onPress={signOut} />
    </CardScreen>
  );
}

const styles = StyleSheet.create({
  text: { fontSize: 15, color: colors.text, marginTop: 8, lineHeight: 21 },
  keyBox: {
    marginTop: 10,
    marginBottom: 6,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.muted,
  },
  key: { fontSize: 17, fontWeight: '700', letterSpacing: 1, color: colors.text, textAlign: 'center' },
});
