import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Message, Page } from '@/components/ui';
import { listNoCardStudents, type NoCardStudent } from '@/lib/cards';
import { colors, radius } from '@/lib/theme';
import { prettyTokens } from '@/lib/types';
import { useCardHeld } from '@/services/useCardHeld';

const PAGE_SIZE = 50;

// "No card yet": students of this campus without a card (mostly imported from the CSV).
// Opened from Home. With ?card=<UID> (a new card tapped on Home), picking a student gives
// them that card; without it, the Give card screen asks for the card.
export default function NoCardScreen() {
  const { card } = useLocalSearchParams<{ card?: string }>();
  // A card tapped on Home must stay on the phone while a student is chosen (item 4).
  useCardHeld(card ?? null);
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<NoCardStudent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Reload whenever this screen is shown (a student may just have got a card), and after typing.
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      const timer = setTimeout(async () => {
        // Only letters, numbers, spaces and dashes, so the search can't break the query.
        const q = search.trim().replace(/[^A-Za-z0-9 -]/g, '');
        const { rows, error } = await listNoCardStudents(q, PAGE_SIZE);
        if (cancelled) return;
        if (error) setError(error.message);
        else {
          setError(null);
          setRows(rows);
        }
      }, 250);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [search]),
  );

  function pick(s: NoCardStudent) {
    router.push({ pathname: '/students/give-card', params: card ? { studentId: s.id, card } : { studentId: s.id } });
  }

  return (
    <Page>
      <Stack.Screen options={{ title: card ? `Give card ${card}` : 'No card yet' }} />
      <Text style={styles.help}>
        {card ? `Choose the student who gets card ${card}.` : 'Students in your campus without a card. Choose one to give them a card.'}
      </Text>
      <TextInput
        style={styles.search}
        value={search}
        onChangeText={setSearch}
        placeholder="Search by student ID or name"
        placeholderTextColor={colors.muted}
        autoCapitalize="characters"
        autoCorrect={false}
      />
      <Message text={error} />

      {rows === null ? (
        <ActivityIndicator color={colors.primary} style={{ marginTop: 24 }} />
      ) : rows.length === 0 ? (
        <Text style={styles.empty}>
          {search.trim() ? 'No student without a card matches your search.' : 'Every student in your campus has a card.'}
        </Text>
      ) : (
        rows.map((s) => (
          <Pressable key={s.id} style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]} onPress={() => pick(s)}>
            <View style={{ flex: 1 }}>
              <Text style={styles.code}>{s.student_code}</Text>
              <Text style={styles.name}>{s.full_name}</Text>
            </View>
            <Text style={styles.balance}>{prettyTokens(s.balance)} tokens</Text>
          </Pressable>
        ))
      )}
      {rows && rows.length === PAGE_SIZE ? (
        <Text style={styles.empty}>Showing the first {PAGE_SIZE}. Search to find others.</Text>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  help: { fontSize: 15, color: colors.muted, marginBottom: 10 },
  search: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: colors.text,
    backgroundColor: colors.card,
    marginBottom: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    marginBottom: 10,
  },
  code: { fontSize: 17, fontWeight: '700', color: colors.text },
  name: { fontSize: 14, color: colors.muted, marginTop: 2 },
  balance: { fontSize: 15, fontWeight: '600', color: colors.text },
  empty: { textAlign: 'center', color: colors.muted, marginTop: 20 },
});
