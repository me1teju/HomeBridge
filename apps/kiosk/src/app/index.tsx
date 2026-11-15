import { StyleSheet, Text, View } from 'react-native';
import { useKiosk } from '@/lib/kiosk';
import { colors } from '@/lib/theme';

// Placeholder: the student login screen comes in the next step.
export default function HomeScreen() {
  const { status } = useKiosk();
  const name = status.state === 'ready' ? status.kioskName : '';

  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Kiosk registered ✓</Text>
      <Text style={styles.sub}>This phone is {name}.</Text>
      <Text style={styles.note}>Student login comes in the next step.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 8 },
  title: { fontSize: 28, fontWeight: '800', color: colors.success },
  sub: { fontSize: 20, color: colors.text },
  note: { fontSize: 15, color: colors.muted, marginTop: 12 },
});
