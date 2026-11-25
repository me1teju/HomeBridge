import { router } from 'expo-router';
import { useState } from 'react';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { tenDigits } from '@/lib/phone';
import { checkEmail } from '@/lib/email';

const MIN_PASSWORD = 8;

// Sign up on one screen (owner, 2026-11-25): mobile number, email, password →
// "Get sign-up code" (the server first checks the number is a student's contact) →
// code from the email → "Create account" (logs in and saves the number).
// Later, with WhatsApp: two tabs, "Sign up with WhatsApp" and "Sign up with email".
export default function SignUpScreen() {
  const { checkSignUpNumber, signUp, confirmSignUp, resendSignUpCode } = useAuth();
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exists, setExists] = useState(false); // the email is already registered

  async function onGetCode() {
    if (busy) return;
    setError(null);
    setExists(false);
    if (phone.replace(/\D/g, '').length < 10) return setError('Please enter your 10-digit mobile number.');
    if (password.length < MIN_PASSWORD) return setError(`Password must be at least ${MIN_PASSWORD} characters.`);
    if (password !== confirm) return setError('The two passwords do not match.');
    setBusy(true);
    try {
      const numberProblem = await checkSignUpNumber(phone); // a student's contact, no account yet?
      if (numberProblem) return setError(numberProblem);
      const emailProblem = await checkEmail(email); // typo or a domain that can't get email?
      if (emailProblem) return setError(emailProblem);
      const message = await signUp(email, password);
      if (message === 'exists') {
        setExists(true);
        return setError('This email already has an account. Please sign in.');
      }
      if (message) return setError(message);
      setInfo(`We sent a sign-up code to ${email.trim()}. It may take a minute; check spam too.`);
      setCodeSent(true);
    } finally {
      setBusy(false);
    }
  }

  async function onCreate() {
    if (busy) return;
    setError(null);
    if (!/^\d{6,10}$/.test(code.trim())) return setError('Enter the sign-up code from the email.');
    setBusy(true);
    const message = await confirmSignUp(email, code, phone);
    setBusy(false);
    if (message) setError(message);
    // On success the layout opens the home screen.
  }

  async function onResend() {
    setBusy(true);
    setError(null);
    const message = await resendSignUpCode(email);
    setBusy(false);
    if (message) setError(message);
    else setInfo(`New code sent to ${email.trim()}. Use the newest email.`);
  }

  function onChangeDetails() {
    setCodeSent(false);
    setCode('');
    setInfo(null);
    setError(null);
  }

  const canEdit = !busy && !codeSent;

  return (
    <CardScreen>
      <Title subtitle="Use the mobile number your child's college office has added">Create account</Title>
      <Field
        label="Mobile number (this is your login ID)"
        value={phone}
        onChangeText={(t) => setPhone(tenDigits(t))}
        placeholder="9876543210"
        keyboardType="number-pad"
        inputMode="numeric"
        autoComplete="tel"
        editable={canEdit}
      />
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
        editable={canEdit}
      />
      <Field
        label="Password"
        value={password}
        onChangeText={setPassword}
        placeholder={`At least ${MIN_PASSWORD} characters`}
        secureTextEntry
        autoComplete="new-password"
        editable={canEdit}
      />
      <Field
        label="Re-enter password"
        value={confirm}
        onChangeText={setConfirm}
        placeholder="Type it again"
        secureTextEntry
        autoComplete="new-password"
        editable={canEdit}
        onSubmitEditing={onGetCode}
      />

      {!codeSent ? (
        <>
          <Message text={error} />
          {exists ? (
            <Button title="Go to sign in" onPress={() => router.replace('/login')} />
          ) : (
            <Button title="Get sign-up code" onPress={onGetCode} busy={busy} />
          )}
        </>
      ) : (
        <>
          <Message text={info} kind="success" />
          <Field
            label="Sign-up code from the email"
            value={code}
            onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 10))}
            placeholder="123456"
            keyboardType="number-pad"
            inputMode="numeric"
            autoComplete="one-time-code"
            editable={!busy}
            onSubmitEditing={onCreate}
          />
          <Message text={error} />
          <Button title="Create account" onPress={onCreate} busy={busy} />
          <Button variant="link" title="Send a new code" onPress={onResend} disabled={busy} />
          <Button variant="link" title="Change number or email" onPress={onChangeDetails} disabled={busy} />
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
