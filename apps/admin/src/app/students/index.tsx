import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Badge, Button, Message, Page } from '@/components/ui';
import { supabase } from '@/lib/supabase';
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
        let query = supabase
          .from('students')
          .select('id, student_code, full_name, balance, is_blocked, blocked_reason, created_at')
          .is('deleted_at', null)
          .order('student_code')
          .limit(PAGE_SIZE);

        // Only letters, numbers, spaces and dashes, so the search can't break the query.
        const q = search.trim().replace(/[^A-Za-z0-9 -]/g, '');
        if (q) query = query.or(`student_code.ilike.%${q}%,full_name.ilike.%${q}%`);

        const { data, error } = await query;
        if (cancelled) return;
        if (error) setError(error.message);
        else {
          setError(null);
          setRows(data as Student[]);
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
