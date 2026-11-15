import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';

const MIN_PASSWORD = 8;

// Two steps: (1) enter email → we send a 6-digit code,
//            (2) enter the code + a new password → logged in.
export default function ForgotPasswordScreen() {
  const { sendResetCode, resetPassword } = useAuth();
  const params = useLocalSearchParams<{ email?: string }>();

  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState(params.email ?? '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSendCode() {
    if (email.trim() === '' || busy) return;
    setBusy(true);
    setError(null);
    const message = await sendResetCode(email);
    setBusy(false);
    if (message) return setError(message);
    setInfo(`We sent a 6-digit code to ${email.trim()}. It may take a minute; check spam too.`);
    setStep('code');
  }

  async function onSave() {
    if (busy) return;
    setError(null);
    if (!/^\d{6}$/.test(code.trim())) return setError('Enter the 6-digit code from the email.');
    if (password.length < MIN_PASSWORD)
      return setError(`New password must be at least ${MIN_PASSWORD} characters.`);
    if (password !== confirm) return setError('The two passwords do not match.');

    setBusy(true);
    const message = await resetPassword(email, code, password);
    setBusy(false);
    if (message) setError(message);
    // On success you're logged in, and the layout opens the home screen.
  }

  return (
    <CardScreen>
      {step === 'email' ? (
        <>
          <Title subtitle="We'll email you a code to set a new password.">Forgot password</Title>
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
            onSubmitEditing={onSendCode}
          />
          <Message text={error} />
          <Button title="Send code" onPress={onSendCode} disabled={email.trim() === ''} busy={busy} />
        </>
      ) : (
        <>
          <Title subtitle={email.trim()}>Set a new password</Title>
          <Message text={info} kind="success" />
          <Field
            label="6-digit code"
            value={code}
            onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))}
            placeholder="123456"
            keyboardType="number-pad"
            inputMode="numeric"
            autoComplete="one-time-code"
            editable={!busy}
          />
          <Field
            label="New password"
            value={password}
            onChangeText={setPassword}
            placeholder={`At least ${MIN_PASSWORD} characters`}
            secureTextEntry
            autoComplete="new-password"
            editable={!busy}
          />
          <Field
            label="Confirm new password"
            value={confirm}
            onChangeText={setConfirm}
            placeholder="Type it again"
            secureTextEntry
            autoComplete="new-password"
            editable={!busy}
            onSubmitEditing={onSave}
          />
          <Message text={error} />
          <Button title="Save new password" onPress={onSave} busy={busy} />
          <Button variant="link" title="Send a new code" onPress={() => setStep('email')} />
        </>
      )}

      <Button
        variant="link"
        title="Back to sign in"
        onPress={() =>
          router.canGoBack() ? router.back() : router.replace({ pathname: '/login', params: { email } })
        }
      />
    </CardScreen>
  );
}
