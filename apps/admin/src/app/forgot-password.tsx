import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';

const MIN_PASSWORD = 8;

// Two steps: (1) enter email → we email a code (6–10 digits, set in Supabase),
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

  function clearCodeForm() {
    setCode('');
    setPassword('');
    setConfirm('');
    setError(null);
    setInfo(null);
  }

  // Used both for the first code and for "Send a new code".
  async function onSendCode() {
    if (email.trim() === '' || busy) return;
    const isResend = step === 'code';
    setBusy(true);
    clearCodeForm();
    const message = await sendResetCode(email);
    setBusy(false);
    if (message) return setError(message);
    setInfo(
      isResend
        ? `New code sent to ${email.trim()}. Older codes no longer work, so use the newest email.`
        : `We sent a code to ${email.trim()}. It may take a minute; check spam too.`,
    );
    setStep('code');
  }

  function onChangeEmail() {
    clearCodeForm();
    setStep('email');
  }

  async function onSave() {
    if (busy) return;
    setError(null);
    if (!/^\d{6,10}$/.test(code.trim())) return setError('Enter the code from the email.');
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
            label="Code from the email"
            value={code}
            onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 10))}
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
          <Button variant="link" title="Send a new code" onPress={onSendCode} disabled={busy} />
          <Button variant="link" title="Use a different email" onPress={onChangeEmail} disabled={busy} />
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
