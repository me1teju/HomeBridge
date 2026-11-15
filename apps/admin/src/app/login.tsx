import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';

export default function LoginScreen() {
  const { signIn } = useAuth();
  const params = useLocalSearchParams<{ email?: string }>();
  const [email, setEmail] = useState(params.email ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const canSubmit = email.trim() !== '' && password !== '';

  async function onSubmit() {
    if (!canSubmit || busy) return;
    setBusy(true);
    setError(null);
    const message = await signIn(email, password);
    setBusy(false);
    if (message) setError(message);
    // On success, the layout automatically switches to the home screen.
  }

  return (
    <CardScreen>
      <Title subtitle="Sign in to continue">HomeBridge Admin</Title>

      <Field
        label="Email"
        value={email}
        onChangeText={setEmail}
        placeholder="you@example.com"
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        inputMode="email"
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
      <Button
        variant="link"
        title="Forgot password?"
        onPress={() => router.push({ pathname: '/forgot-password', params: { email: email.trim() } })}
      />
    </CardScreen>
  );
}
