import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Badge, Button, Message, Page } from '@/components/ui';
import { api } from '@/lib/api';
import { colors, radius } from '@/lib/theme';
import { prettyTokens, type Student } from '@/lib/types';

const PAGE_SIZE = 50;

export default function StudentsListScreen() {
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<Student[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Reload whenever this screen is shown, and (after a short pause) when the search changes.
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      const timer = setTimeout(async () => {
        // Only letters, numbers, spaces and dashes (the server cleans it the same way).
        const q = search.trim().replace(/[^A-Za-z0-9 -]/g, '');
        const { data, error } = await api.staff.students<Student[]>({ q, limit: PAGE_SIZE });
        if (cancelled) return;
        if (error) setError(error.message);
        else {
          setError(null);
          setRows(data);
        }
      }, 250);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [search]),
  );

  return (
    <Page>
      <TextInput
        style={styles.search}
        value={search}
        onChangeText={setSearch}
        placeholder="Search by roll number or name"
        placeholderTextColor={colors.muted}
        autoCapitalize="characters"
        autoCorrect={false}
      />

      <Button title="+ Add student" onPress={() => router.push('/students/new')} />
      <View style={{ height: 16 }} />

      <Message text={error} />

      {rows === null ? (
        <ActivityIndicator color={colors.primary} style={{ marginTop: 24 }} />
      ) : rows.length === 0 ? (
        <Text style={styles.empty}>{search.trim() ? 'No students match your search.' : 'No students yet.'}</Text>
      ) : (
        rows.map((s) => (
          <Pressable
            key={s.id}
            style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
            onPress={() => router.push({ pathname: '/students/[id]', params: { id: s.id } })}>
            <View style={{ flex: 1 }}>
              <Text style={styles.code}>{s.student_code}</Text>
              <Text style={styles.name}>{s.full_name}</Text>
            </View>
            <View style={{ alignItems: 'flex-end', gap: 6 }}>
              <Text style={styles.balance}>{prettyTokens(s.balance)} tokens</Text>
              {s.is_blocked ? <Badge text="Blocked" tone="danger" /> : null}
            </View>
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
  search: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: colors.text,
    backgroundColor: colors.card,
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
