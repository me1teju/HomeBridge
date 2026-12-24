import { router } from 'expo-router';
import { useState } from 'react';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { useT } from '@/lib/language';
import { tenDigits } from '@/lib/phone';
import { checkEmail } from '@/lib/email';

const MIN_PASSWORD = 8;

// Sign up on one screen (owner, 2026-11-25): mobile number, email, password →
// "Get sign-up code" (the server first checks the number is a student's contact) →
// code from the email → "Create account" (logs in and saves the number).
// The password stays on this screen and is sent together with the code.
// Later, with WhatsApp: two tabs, "Sign up with WhatsApp" and "Sign up with email".
// (Messages from the server and the email check are still in English.)
export default function SignUpScreen() {
  const { checkSignUpNumber, signUp, confirmSignUp, resendSignUpCode } = useAuth();
  const t = useT();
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
    if (phone.replace(/\D/g, '').length < 10) return setError(t('signup.errPhone'));
    if (password.length < MIN_PASSWORD) return setError(t('signup.errPassword', { n: MIN_PASSWORD }));
    if (password !== confirm) return setError(t('common.mismatch'));
    setBusy(true);
    try {
      const numberProblem = await checkSignUpNumber(phone); // a student's contact, no account yet?
      if (numberProblem) return setError(numberProblem);
      const emailProblem = await checkEmail(email); // typo or a domain that can't get email?
      if (emailProblem) return setError(emailProblem);
      const message = await signUp(phone, email);
      if (message === 'exists') {
        setExists(true);
        return setError(t('signup.exists'));
      }
      if (message) return setError(message);
      setInfo(t('signup.sent', { email: email.trim() }));
      setCodeSent(true);
    } finally {
      setBusy(false);
    }
  }

  async function onCreate() {
    if (busy) return;
    setError(null);
    if (!/^\d{6,10}$/.test(code.trim())) return setError(t('signup.errCode'));
    setBusy(true);
    const message = await confirmSignUp(email, code, phone, password);
    setBusy(false);
    if (message) setError(message);
    // On success the layout opens the home screen.
  }

  async function onResend() {
    setBusy(true);
    setError(null);
    const message = await resendSignUpCode(phone, email);
    setBusy(false);
    if (message) setError(message);
    else setInfo(t('signup.resent', { email: email.trim() }));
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
      <Title subtitle={t('signup.subtitle')}>{t('signup.title')}</Title>
      <Field
        label={t('signup.phone')}
        value={phone}
        onChangeText={(v) => setPhone(tenDigits(v))}
        placeholder="9876543210"
        keyboardType="number-pad"
        inputMode="numeric"
        autoComplete="tel"
        editable={canEdit}
      />
      <Field
        label={t('common.email')}
        value={email}
        onChangeText={(v) => {
          setEmail(v);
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
        label={t('login.password')}
        value={password}
        onChangeText={setPassword}
        placeholder={t('common.minChars', { n: MIN_PASSWORD })}
        secureTextEntry
        autoComplete="new-password"
        editable={canEdit}
      />
      <Field
        label={t('signup.confirm')}
        value={confirm}
        onChangeText={setConfirm}
        placeholder={t('common.typeAgain')}
        secureTextEntry
        autoComplete="new-password"
        editable={canEdit}
        onSubmitEditing={onGetCode}
      />

      {!codeSent ? (
        <>
          <Message text={error} />
          {exists ? (
            <Button title={t('signup.goSignIn')} onPress={() => router.replace('/login')} />
          ) : (
            <Button title={t('signup.getCode')} onPress={onGetCode} busy={busy} />
          )}
        </>
      ) : (
        <>
          <Message text={info} kind="success" />
          <Field
            label={t('signup.codeLabel')}
            value={code}
            onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 10))}
            placeholder="123456"
            keyboardType="number-pad"
            inputMode="numeric"
            autoComplete="one-time-code"
            editable={!busy}
            onSubmitEditing={onCreate}
          />
          <Message text={error} />
          <Button title={t('signup.title')} onPress={onCreate} busy={busy} />
          <Button variant="link" title={t('common.sendNewCode')} onPress={onResend} disabled={busy} />
          <Button variant="link" title={t('signup.change')} onPress={onChangeDetails} disabled={busy} />
        </>
      )}
      <Button
        variant="link"
        title={t('common.backToSignIn')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/login'))}
      />
    </CardScreen>
  );
}
