import { router } from 'expo-router';
import { useState } from 'react';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { tenDigits } from '@/lib/phone';

// Login with phone number + password.
export default function LoginScreen() {
  const { signIn, loggedOutMessage } = useAuth();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const canSubmit = phone.replace(/\D/g, '').length >= 10 && password !== '';

  async function onSubmit() {
    if (!canSubmit || busy) return;
    setBusy(true);
    setError(null);
    const message = await signIn(phone, password);
    setBusy(false);
    if (message) setError(message);
    // On success the layout opens the home screen by itself.
  }

  return (
    <CardScreen>
      <Title subtitle="Stay in touch with your child">Hello Bheta</Title>
      {loggedOutMessage ? <Message text={loggedOutMessage} /> : null}

      <Field
        label="Mobile number"
        value={phone}
        onChangeText={(t) => setPhone(tenDigits(t))}
        placeholder="9876543210"
        keyboardType="number-pad"
        inputMode="numeric"
        autoComplete="tel"
        editable={!busy}
        onSubmitEditing={onSubmit}
      />
      <Field
        label="Password"
        value={password}
        onChangeText={setPassword}
        placeholder="Password"
        secureTextEntry
        autoComplete="password"
        editable={!busy}
        onSubmitEditing={onSubmit}
      />

      <Message text={error} />
      <Button title="Sign in" onPress={onSubmit} disabled={!canSubmit} busy={busy} />
      <Button variant="link" title="Forgot password?" onPress={() => router.push('/forgot-password')} />
      <Button variant="link" title="New here? Create an account" onPress={() => router.push('/signup')} />
    </CardScreen>
  );
}
