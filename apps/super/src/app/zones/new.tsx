import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { Button, Card, Field, Message, Page } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';
import { cleanZoneId, functionError, isCampusCode, randomPin } from '@/lib/zones';

// Add a zone: Zone ID + name + 6-digit PIN. The server (create-zone) makes the
// zone's hidden login and checks everything again.
export default function NewZoneScreen() {
  const [zoneId, setZoneId] = useState('');
  const [name, setName] = useState('');
  const [pin, setPin] = useState(randomPin());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const valid = isCampusCode(zoneId.trim()) && name.trim() !== '' && /^\d{6}$/.test(pin);

  async function onSave() {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const { data, error } = await supabase.functions.invoke('create-zone', {
      body: { login_id: zoneId, name, pin },
    });
    setBusy(false);
    if (error) return setError(await functionError(error, 'Could not create the campus. Please try again.'));
    router.replace({ pathname: '/zones/[id]', params: { id: (data as { id: string }).id } });
  }

  return (
    <Page>
      <Card title="New campus">
        <Field
          label="Campus ID (what the team types to log in)"
          value={zoneId}
          onChangeText={(t) => setZoneId(cleanZoneId(t).replace(/[ -]/g, '').slice(0, 5))}
          placeholder="e.g. MYP01"
          autoCapitalize="characters"
          autoCorrect={false}
          editable={!busy}
        />
        <Text style={styles.hint}>
          3 letters for the campus name + 2 numbers (01 if it's the only campus with those letters, then 02, 03…).
          Every student's roll number starts with it, so it can never be changed later.
        </Text>
        <Field
          label="Campus name"
          value={name}
          onChangeText={setName}
          placeholder="e.g. Hostel blocks A–C"
          editable={!busy}
        />
        <Field
          label="PIN (6 numbers)"
          value={pin}
          onChangeText={(t) => setPin(t.replace(/\D/g, '').slice(0, 6))}
          keyboardType="number-pad"
          inputMode="numeric"
          maxLength={6}
          editable={!busy}
          onSubmitEditing={onSave}
        />
        <Button variant="link" title="Make a new random PIN" onPress={() => setPin(randomPin())} disabled={busy} />
        <Text style={styles.hint}>Give the Campus ID and PIN to the campus team. You can see the PIN again later.</Text>
        <Message text={error} />
        <Button title="Add campus" onPress={onSave} disabled={!valid} busy={busy} />
      </Card>
    </Page>
  );
}

const styles = StyleSheet.create({
  hint: { fontSize: 13, color: colors.muted, marginTop: 6 },
});
