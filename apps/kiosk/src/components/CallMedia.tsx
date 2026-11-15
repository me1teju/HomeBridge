// Browser version: calls only work in the kiosk app on a phone, so this shows
// a note and just the End button. (The phone version is CallMedia.native.tsx.)
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '@/lib/theme';

export type CallMediaProps = {
  serverUrl: string;
  token: string;
  video: boolean;
  contactName: string;
  onDisconnected: () => void;
  onHangUp: () => void;
};

export default function CallMedia({ onHangUp }: CallMediaProps) {
  return (
    <View style={styles.box}>
      <Text style={styles.text}>Sound and video only work in the kiosk app on a phone.</Text>
      <Text style={styles.text}>(Billing works here, for testing.)</Text>
      <Pressable style={styles.end} onPress={onHangUp}>
        <Text style={styles.endText}>End call</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#1b2a41', padding: 24, gap: 8 },
  text: { color: '#fff', fontSize: 16, textAlign: 'center' },
  end: { marginTop: 24, backgroundColor: colors.danger, paddingHorizontal: 48, paddingVertical: 18, borderRadius: 40 },
  endText: { color: '#fff', fontSize: 20, fontWeight: '800' },
});
