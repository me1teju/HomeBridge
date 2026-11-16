import { router } from 'expo-router';
import { useState } from 'react';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { checkEmail } from '@/lib/email';

const MIN_PASSWORD = 8;

// Sign up: (1) email + password → (2) code from the email → (3) phone + name (profile screen).
export default function SignUpScreen() {
  const { signUp, confirmSignUp, resendSignUpCode } = useAuth();
  const [step, setStep] = useState<'account' | 'code'>('account');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exists, setExists] = useState(false); // the email is already registered

  async function onCreate() {
    if (busy) return;
    setError(null);
    setExists(false);
    if (password.length < MIN_PASSWORD) return setError(`Password must be at least ${MIN_PASSWORD} characters.`);
    if (password !== confirm) return setError('The two passwords do not match.');
    setBusy(true);
    const emailProblem = await checkEmail(email); // typo or a domain that can't get email?
    if (emailProblem) {
      setBusy(false);
      return setError(emailProblem);
    }
    const message = await signUp(email, password);
    setBusy(false);
    if (message === 'exists') {
      setExists(true);
      return setError('This email already has an account. Please sign in.');
    }
    if (message) return setError(message);
    setInfo(`We sent a code to ${email.trim()}. It may take a minute; check spam too.`);
    setStep('code');
  }

  async function onConfirm() {
    if (busy) return;
    setError(null);
    if (!/^\d{6,10}$/.test(code.trim())) return setError('Enter the code from the email.');
    setBusy(true);
    const message = await confirmSignUp(email, code);
    setBusy(false);
    if (message) setError(message);
    // On success the layout opens the "your details" screen.
  }

  async function onResend() {
    setBusy(true);
    setError(null);
    const message = await resendSignUpCode(email);
    setBusy(false);
    if (message) setError(message);
    else setInfo(`New code sent to ${email.trim()}. Use the newest email.`);
  }

  return (
    <CardScreen>
      {step === 'account' ? (
        <>
          <Title subtitle="Step 1 of 3: your email and a password">Create account</Title>
          <Field
            label="Email"
            value={email}
            onChangeText={(t) => {
              setEmail(t);
              setExists(false); // a different email: let them try again
            }}
            placeholder="you@gmail.com"
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            inputMode="email"
            editable={!busy}
          />
          <Field
            label="Password"
            value={password}
            onChangeText={setPassword}
            placeholder={`At least ${MIN_PASSWORD} characters`}
            secureTextEntry
            autoComplete="new-password"
            editable={!busy}
          />
          <Field
            label="Confirm password"
            value={confirm}
            onChangeText={setConfirm}
            placeholder="Type it again"
            secureTextEntry
            autoComplete="new-password"
            editable={!busy}
            onSubmitEditing={onCreate}
          />
          <Message text={error} />
          {exists ? (
            <Button title="Go to sign in" onPress={() => router.replace('/login')} />
          ) : (
            <Button title="Continue" onPress={onCreate} busy={busy} />
          )}
        </>
      ) : (
        <>
          <Title subtitle="Step 2 of 3: confirm your email">Enter the code</Title>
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
            onSubmitEditing={onConfirm}
          />
          <Message text={error} />
          <Button title="Confirm" onPress={onConfirm} busy={busy} />
          <Button variant="link" title="Send a new code" onPress={onResend} disabled={busy} />
          <Button variant="link" title="Use a different email" onPress={() => setStep('account')} disabled={busy} />
        </>
      )}
      <Button
        variant="link"
        title="Back to sign in"
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/login'))}
      />
    </CardScreen>
  );
}
