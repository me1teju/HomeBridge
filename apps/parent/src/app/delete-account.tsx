import { router } from 'expo-router';
import { useState } from 'react';
import { Text } from 'react-native';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { confirm } from '@/lib/confirm';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';

// "Delete my account" (2026-11-20; Apple and Google require it). The parent
// types their password, confirms, and the server (delete-account Edge Function)
// deletes the login and the parent's details. The student's call history and
// contact list belong to the college and stay.
export default function DeleteAccountScreen() {
  const { signOut } = useAuth();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onDelete() {
    if (busy) return;
    setError(null);
    if (password === '') return setError('Enter your password.');
    const sure = await confirm(
      'Delete your account?',
      'This can\'t be undone. You will stop getting calls and alerts on this phone.',
      'Delete',
    );
    if (!sure) return;

    setBusy(true);
    const { error } = await supabase.functions.invoke('delete-account', { body: { password } });
    if (error) {
      let msg = 'Could not delete your account. Please try again.';
      try {
        const body = await (error as { context?: Response }).context?.json();
        if (body?.error) msg = body.error;
      } catch {}
      setBusy(false);
      return setError(msg);
    }
    await signOut('Your account has been deleted.');
  }

  return (
    <CardScreen>
      <Title subtitle="This deletes your Hello Bheta account from this app.">Delete my account</Title>
      <Text style={{ color: colors.text, fontSize: 15, lineHeight: 22 }}>
        {'We will delete your name, phone number, email, password and notifications. Your phone will stop ' +
          'getting calls from the kiosk.\n\n' +
          "Your child's call history and contact list belong to the college and are not deleted. " +
          'To stop being a contact completely, ask the college office.\n\n' +
          'You can sign up again later with the same phone number.'}
      </Text>
      <Field
        label="Your password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="current-password"
        editable={!busy}
        onSubmitEditing={onDelete}
      />
      <Message text={error} />
      <Button title="Delete my account" variant="danger" onPress={onDelete} disabled={password === ''} busy={busy} />
      <Button title="Cancel" variant="link" onPress={() => router.back()} disabled={busy} />
    </CardScreen>
  );
}
