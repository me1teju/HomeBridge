import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text } from 'react-native';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { LANGUAGES, useLanguage, useT } from '@/lib/language';
import { tenDigits } from '@/lib/phone';
import { colors } from '@/lib/theme';

// Login with phone number + password.
export default function LoginScreen() {
  const { signIn, loggedOutMessage } = useAuth();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useT();
  const { lang } = useLanguage();
  const langName = LANGUAGES.find((l) => l.code === lang)?.name ?? 'English';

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
      <Pressable
        onPress={() => router.push('/language')}
        hitSlop={8}
        accessibilityRole="button"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-end', marginBottom: 8 }}>
        <MaterialIcons name="translate" size={20} color={colors.primary} />
        <Text style={{ color: colors.primary, fontWeight: '700', fontSize: 15 }}>{langName}</Text>
      </Pressable>
      <Title subtitle={t('login.subtitle')}>Hello Bheta</Title>
      {loggedOutMessage ? <Message text={loggedOutMessage} /> : null}

      <Field
        label={t('login.phone')}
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
        label={t('login.password')}
        value={password}
        onChangeText={setPassword}
        placeholder={t('login.password')}
        secureTextEntry
        autoComplete="password"
        editable={!busy}
        onSubmitEditing={onSubmit}
      />

      <Message text={error} />
      <Button title={t('login.signIn')} onPress={onSubmit} disabled={!canSubmit} busy={busy} />
      <Button variant="link" title={t('login.forgot')} onPress={() => router.push('/forgot-password')} />
      <Button variant="link" title={t('login.new')} onPress={() => router.push('/signup')} />
    </CardScreen>
  );
}
