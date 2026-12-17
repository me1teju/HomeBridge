import { useState } from 'react';
import { Text } from 'react-native';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { colors } from '@/lib/theme';

// Zone login: Zone ID + 6-digit PIN. There is no "forgot PIN" here on purpose:
// only a super user can see or change a zone's PIN (in the Super app).
export default function LoginScreen() {
  const { signIn, loggedOutMessage } = useAuth();
  const [zoneId, setZoneId] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const canSubmit = zoneId.trim().length >= 3 && /^\d{6}$/.test(pin);

  async function onSubmit() {
    if (!canSubmit || busy) return;
    setBusy(true);
    setError(null);
    const message = await signIn(zoneId, pin);
    setBusy(false);
    if (message) {
      setError(message);
      setPin('');
    }
    // On success, the layout automatically switches to the home screen.
  }

  return (
    <CardScreen>
      <Title subtitle="Log in with your campus's ID and PIN">Hello Bheta Admin</Title>

      {loggedOutMessage && !error ? <Message text={loggedOutMessage} /> : null}

      <Field
        label="Campus ID"
        value={zoneId}
        onChangeText={(t) => setZoneId(t.toUpperCase().replace(/[^A-Z0-9 -]/g, ''))}
        placeholder="e.g. MYP01"
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        maxLength={20}
        editable={!busy}
        onSubmitEditing={onSubmit}
      />
      <Field
        label="PIN (6 numbers)"
        value={pin}
        onChangeText={(t) => setPin(t.replace(/\D/g, '').slice(0, 6))}
        placeholder="••••••"
        keyboardType="number-pad"
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        secureTextEntry
        editable={!busy}
        onSubmitEditing={onSubmit}
      />

      <Message text={error} />

      <Button title="Log in" onPress={onSubmit} disabled={!canSubmit} busy={busy} />
      <Text style={{ color: colors.muted, fontSize: 13, textAlign: 'center', marginTop: 14 }}>
        Forgot the PIN? Ask your super user.
      </Text>
    </CardScreen>
  );
}
