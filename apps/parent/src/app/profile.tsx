import { useState } from 'react';
import { Button, CardScreen, Field, Message, Title } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { tenDigits } from '@/lib/phone';

// Sign up, step 3: phone number (your login ID) and name.
// Use the same mobile number the college has for you: that is how your
// child's account is linked to you.
export default function ProfileScreen() {
  const { saveProfile, signOut } = useAuth();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSave() {
    if (busy) return;
    setError(null);
    if (!name.trim()) return setError('Please enter your name.');
    if (phone.replace(/\D/g, '').length < 10) return setError('Please enter your 10-digit mobile number.');
    setBusy(true);
    const message = await saveProfile(name, phone);
    setBusy(false);
    if (message) setError(message);
    // On success the layout opens the home screen.
  }

  return (
    <CardScreen>
      <Title subtitle="Step 3 of 3: your details">Almost done</Title>
      <Field label="Your name" value={name} onChangeText={setName} placeholder="e.g. Lakshmi" editable={!busy} />
      <Field
        label="Mobile number (this is your login ID)"
        value={phone}
        onChangeText={(t) => setPhone(tenDigits(t))}
        placeholder="9876543210"
        keyboardType="number-pad"
        inputMode="numeric"
        autoComplete="tel"
        editable={!busy}
        onSubmitEditing={onSave}
      />
      <Message
        kind="success"
        text="Use the mobile number your child's college office has added. That is how we link you to your child. Other numbers can't sign up."
      />
      <Message text={error} />
      <Button title="Finish" onPress={onSave} busy={busy} />
      <Button variant="link" title="Cancel and sign out" onPress={() => signOut()} disabled={busy} />
    </CardScreen>
  );
}
