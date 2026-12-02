import { Modal, StyleSheet, Text, View } from 'react-native';
import { Button } from '@/components/ui';
import { colors, radius } from '@/lib/theme';

// "Are you sure?" for every card action that resets tokens. Shows the exact amounts
// (from preview_card_change) and needs a tap on the red "Reset tokens and continue".
// (The phone's own pop-up can't show a red button on Android, so this is our own.)
export function ResetConfirm({
  visible,
  title,
  lines,
  busy,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  title: string;
  lines: string[];
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <View style={styles.box}>
          <Text style={styles.title}>{title}</Text>
          {lines.map((l, i) => (
            <Text key={i} style={styles.line}>
              {l}
            </Text>
          ))}
          <Button title="Reset tokens and continue" variant="danger" onPress={onConfirm} busy={busy} />
          <Button title="Cancel" variant="secondary" onPress={onCancel} disabled={busy} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: 24 },
  box: { backgroundColor: colors.card, borderRadius: radius, padding: 18, width: '100%', maxWidth: 520, alignSelf: 'center' },
  title: { fontSize: 18, fontWeight: '800', color: colors.danger, marginBottom: 8 },
  line: { fontSize: 16, color: colors.text, marginTop: 6 },
});
