import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, Message } from '@/components/ui';
import { isValidUid, normalizeUid } from '@/services/cardUid';
import { cardOnPhone, setIdleMessage, simulateRemove, simulateTap, startCardReader } from '@/services/cardReader';
import { colors, radius } from '@/lib/theme';

// Starts the card reader for the whole app, also on the login screen: while the app is open,
// our cards never go to Android or another NFC app. Logged out, a tap only says
// "Log in to use a card". In test builds (__DEV__), logged in, it also shows a small
// "Simulate card" button, so card flows can be tried without a card.
export function CardReaderHost({ loggedIn }: { loggedIn: boolean }) {
  useEffect(() => startCardReader(), []);
  useEffect(() => {
    setIdleMessage(loggedIn ? 'Go to Home to use a card' : 'Log in to use a card');
  }, [loggedIn]);
  return __DEV__ && loggedIn ? <SimulateCardButton /> : null;
}

function SimulateCardButton() {
  const [open, setOpen] = useState(false);
  const [uid, setUid] = useState('F1929821');
  const [error, setError] = useState<string | null>(null);

  function onTap() {
    const clean = normalizeUid(uid);
    if (!isValidUid(clean)) {
      return setError('Use 8 or 14 letters/numbers 0–9, A–F, e.g. F1929821');
    }
    setError(null);
    setOpen(false);
    simulateTap(clean);
  }

  return (
    <>
      <Pressable style={styles.fab} onPress={() => setOpen(true)} accessibilityLabel="Simulate card">
        <Text style={styles.fabText}>Simulate card</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.backdrop}>
          <View style={styles.box}>
            <Text style={styles.title}>Simulate a card tap (test builds only)</Text>
            <TextInput
              style={styles.input}
              value={uid}
              onChangeText={setUid}
              autoCapitalize="characters"
              autoCorrect={false}
              placeholder="F1929821"
              placeholderTextColor={colors.muted}
              onSubmitEditing={onTap}
            />
            <Message text={error} />
            <Button title="Tap card" onPress={onTap} />
            <Button
              title={cardOnPhone() ? `Take card ${cardOnPhone()} off the phone` : "Take the card off the phone"}
              variant="secondary"
              onPress={() => {
                setOpen(false);
                simulateRemove();
              }}
            />
            <Button title="Cancel" variant="secondary" onPress={() => setOpen(false)} />
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: 'absolute',
    right: 12,
    bottom: 24,
    backgroundColor: '#5b21b6',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
    opacity: 0.85,
  },
  fabText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: 24 },
  box: { backgroundColor: colors.card, borderRadius: radius, padding: 18, gap: 8 },
  title: { fontSize: 16, fontWeight: '700', color: colors.text, marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 18,
    fontWeight: '600',
    color: colors.text,
    backgroundColor: colors.card,
    letterSpacing: 1,
  },
});
