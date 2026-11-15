import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { OperatorSelect } from '@/components/OperatorSelect';
import { Button, Card, Field, Message, Page } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';

const styles = StyleSheet.create({
  label: { fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6, marginTop: 12 },
});

export default function NewKioskScreen() {
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [operatorId, setOperatorId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSave() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    // The server checks the name isn't already used, and returns the new kiosk's id.
    const { data, error } = await supabase.rpc('create_kiosk', {
      p_name: name,
      p_location: location,
      p_operator_id: operatorId,
    });
    setBusy(false);
    if (error) return setError(error.message);
    // Open the new kiosk's page, so its unlock PIN can be set straight away.
    router.replace({ pathname: '/kiosks/[id]', params: { id: data as string } });
  }

  return (
    <Page>
      <Card title="New kiosk">
        <Field
          label="Kiosk name"
          value={name}
          onChangeText={setName}
          placeholder="e.g. Kiosk 3 – Hostel B"
          editable={!busy}
        />
        <Field
          label="Location (optional)"
          value={location}
          onChangeText={setLocation}
          placeholder="e.g. Hostel B, ground floor"
          editable={!busy}
          onSubmitEditing={onSave}
        />
        <Text style={styles.label}>Operator who looks after it</Text>
        <OperatorSelect
          label="Operator"
          value={operatorId}
          onChange={setOperatorId}
          noneLabel="No operator yet"
          operatorsOnly
          activeOnly
        />
        <Message text={error} />
        <Button title="Add kiosk" onPress={onSave} disabled={!name.trim()} busy={busy} />
      </Card>
    </Page>
  );
}
