import { router } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Field, Message, Page } from '@/components/ui';
import { supabase } from '@/lib/supabase';

export default function NewStudentScreen() {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const canSave = code.trim() !== '' && name.trim() !== '';

  async function onSave() {
    if (!canSave || busy) return;
    setBusy(true);
    setError(null);
    // The server checks the ID format and that it isn't already used.
    const { data, error } = await supabase.rpc('create_student', {
      p_student_code: code,
      p_full_name: name,
    });
    setBusy(false);
    if (error) return setError(error.message);
    // Open the new student's page, so contacts can be added straight away.
    router.replace({ pathname: '/students/[id]', params: { id: data.id } });
  }

  return (
    <Page>
      <Card title="New student">
        <Field
          label="Student ID (as printed on the ID card)"
          value={code}
          onChangeText={(t) => setCode(t.toUpperCase())}
          placeholder="e.g. 22CS101"
          autoCapitalize="characters"
          autoCorrect={false}
          editable={!busy}
        />
        <Field
          label="Full name"
          value={name}
          onChangeText={setName}
          placeholder="e.g. Ravi Kumar"
          autoCapitalize="words"
          editable={!busy}
          onSubmitEditing={onSave}
        />
        <Message text={error} />
        <Button title="Add student" onPress={onSave} disabled={!canSave} busy={busy} />
      </Card>
    </Page>
  );
}
