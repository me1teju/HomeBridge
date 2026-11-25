import { router } from 'expo-router';
import { useState } from 'react';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { useT } from '@/lib/language';

const MIN_PASSWORD = 8;

// Two steps: (1) enter email → we email a code (6–10 digits, set in Supabase),
//            (2) enter the code + a new password → logged in.
// (Messages from the server are still in English.)
export default function ForgotPasswordScreen() {
  const { sendResetCode, resetPassword } = useAuth();
  const t = useT();

  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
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
    setInfo(t(isResend ? 'forgot.resent' : 'forgot.sent', { email: email.trim() }));
    setStep('code');
  }

  function onChangeEmail() {
    clearCodeForm();
    setStep('email');
  }

  async function onSave() {
    if (busy) return;
    setError(null);
    if (!/^\d{6,10}$/.test(code.trim())) return setError(t('forgot.errCode'));
    if (password.length < MIN_PASSWORD) return setError(t('forgot.errPassword', { n: MIN_PASSWORD }));
    if (password !== confirm) return setError(t('common.mismatch'));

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
          <Title subtitle={t('forgot.subtitle')}>{t('forgot.title')}</Title>
          <Field
            label={t('common.email')}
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
          <Button title={t('forgot.send')} onPress={onSendCode} disabled={email.trim() === ''} busy={busy} />
        </>
      ) : (
        <>
          <Title subtitle={email.trim()}>{t('forgot.newTitle')}</Title>
          <Message text={info} kind="success" />
          <Field
            label={t('forgot.codeLabel')}
            value={code}
            onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 10))}
            placeholder="123456"
            keyboardType="number-pad"
            inputMode="numeric"
            autoComplete="one-time-code"
            editable={!busy}
          />
          <Field
            label={t('forgot.newPassword')}
            value={password}
            onChangeText={setPassword}
            placeholder={t('common.minChars', { n: MIN_PASSWORD })}
            secureTextEntry
            autoComplete="new-password"
            editable={!busy}
          />
          <Field
            label={t('forgot.confirm')}
            value={confirm}
            onChangeText={setConfirm}
            placeholder={t('common.typeAgain')}
            secureTextEntry
            autoComplete="new-password"
            editable={!busy}
            onSubmitEditing={onSave}
          />
          <Message text={error} />
          <Button title={t('forgot.save')} onPress={onSave} busy={busy} />
          <Button variant="link" title={t('common.sendNewCode')} onPress={onSendCode} disabled={busy} />
          <Button variant="link" title={t('forgot.differentEmail')} onPress={onChangeEmail} disabled={busy} />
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
