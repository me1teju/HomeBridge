import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Button, Card, Field } from '@/components/ui';
import { MAX_NEW_PARENTS, type ParentInput } from '@/lib/cards';
import { colors } from '@/lib/theme';

// 1 to 3 parent contacts, saved together with a card (same checks as a contact slot:
// a name and exactly 10 digits). Free, unless the contact fee is on (fee > 0).
export function ParentsForm({
  parents,
  onChange,
  editable,
  fee = 0,
}: {
  parents: ParentInput[];
  onChange: (list: ParentInput[]) => void;
  editable: boolean;
  fee?: number;
}) {
  const set = (i: number, change: Partial<ParentInput>) =>
    onChange(parents.map((p, j) => (j === i ? { ...p, ...change } : p)));

  return (
    <Card title={`Parent contacts (1 to ${MAX_NEW_PARENTS})`}>
      <Text style={styles.muted}>
        This student has no parent contacts yet.{' '}
        {fee > 0 ? `Each one costs ${fee} tokens (see below).` : 'Adding them now is free.'} More can be added later on
        the student's page.
      </Text>
      {parents.map((p, i) => (
        <View key={i} style={styles.parent}>
          <View style={styles.row}>
            <Text style={styles.slotLabel}>Contact {i + 1}</Text>
            {i > 0 && editable ? (
              <Pressable onPress={() => onChange(parents.filter((_, j) => j !== i))} hitSlop={8}>
                <Text style={styles.remove}>Remove</Text>
              </Pressable>
            ) : null}
          </View>
          <Field label="Name" value={p.name} onChangeText={(t) => set(i, { name: t })} placeholder="e.g. Mother" editable={editable} />
          <Field
            label="Mobile number (10 digits)"
            value={p.phone}
            onChangeText={(t) => set(i, { phone: t.replace(/\D/g, '').slice(0, 10) })} // digits only, max 10
            maxLength={10}
            placeholder="9876543210"
            keyboardType="phone-pad"
            inputMode="tel"
            editable={editable}
          />
          {p.phone.length > 0 && p.phone.length !== 10 ? (
            <Text style={styles.phoneHint}>{p.phone.length} of 10 digits. Enter all 10 digits to save.</Text>
          ) : null}
        </View>
      ))}
      {parents.length < MAX_NEW_PARENTS && editable ? (
        <Button title="+ Add another contact" variant="secondary" onPress={() => onChange([...parents, { name: '', phone: '' }])} />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  muted: { fontSize: 14, color: colors.muted },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  parent: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12, marginTop: 12 },
  slotLabel: { fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase' },
  remove: { color: colors.danger, fontWeight: '600' },
  phoneHint: { fontSize: 13, color: colors.danger, marginTop: -6, marginBottom: 6 },
});
