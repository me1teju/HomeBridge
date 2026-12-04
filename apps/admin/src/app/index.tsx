import { MaterialIcons } from '@expo/vector-icons';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
// Scrolls the search box above the on-screen keyboard (Android and iPhone).
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { SafeAreaView } from 'react-native-safe-area-context';
import { HomeCardTaps, NfcOffStrip, NoCardButton } from '@/components/HomeCards';
import { Badge, Button } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';
import { versionText } from '@/lib/version';
import { prettyTokens, type Student } from '@/lib/types';

// Home screen after a zone logs in. Tiles without an href show "Coming soon".
// History is the small icon at the top; today's cash total is the line under the name.
// The search box finds a student and opens their page (recharge, contacts, block…);
// "+ Add student" is under it. The Students list screen is no longer linked from Home.
// (Zone management, kiosk setup and trends are in the separate Super app.)
const MENU: { title: string; note: string; href?: Href }[] = [
  { title: 'Kiosks', note: 'Active and inactive devices', href: '/kiosks' as Href },
];

type TodayRow = { amount: number; recharge_reversals: { id: number } | { id: number }[] | null };

function isReverted(r: TodayRow) {
  const rev = r.recharge_reversals;
  return Array.isArray(rev) ? rev.length > 0 : rev !== null;
}

export default function HomeScreen() {
  const { staff, signOut } = useAuth();
  const [today, setToday] = useState<{ count: number; total: number } | null>(null);

  // Recharges this login made since midnight, not undone (for counting the cash).
  // Reloads every time Home is shown again, e.g. after a recharge.
  useFocusEffect(
    useCallback(() => {
      if (!staff) return;
      let cancelled = false;
      const midnight = new Date();
      midnight.setHours(0, 0, 0, 0);
      supabase
        .from('recharges')
        .select('amount, recharge_reversals(id)')
        .eq('staff_id', staff.id)
        .gte('created_at', midnight.toISOString())
        .then(({ data, error }) => {
          if (cancelled || error) return;
          const counted = ((data ?? []) as TodayRow[]).filter((r) => !isReverted(r));
          setToday({ count: counted.length, total: counted.reduce((sum, r) => sum + r.amount, 0) });
        });
      return () => {
        cancelled = true;
      };
    }, [staff]),
  );

  if (!staff) return null;

  const items = MENU;

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAwareScrollView contentContainerStyle={styles.content} bottomOffset={60}>
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.hello}>Hello, {staff.full_name}</Text>
            <Text style={styles.role}>Campus {staff.login_id}</Text>
          </View>
          <Pressable
            style={({ pressed }) => [styles.iconButton, pressed && { opacity: 0.6 }]}
            onPress={() => router.push('/history' as Href)}
            accessibilityLabel="History">
            <MaterialIcons name="history" size={24} color={colors.primary} />
            <Text style={styles.iconLabel}>History</Text>
          </Pressable>
          <Pressable style={styles.logout} onPress={signOut}>
            <Text style={styles.logoutText}>Log out</Text>
          </Pressable>
        </View>

        <Pressable onPress={() => router.push('/history' as Href)} style={styles.today}>
          <Text style={styles.todayText}>
            Today:{' '}
            {today === null
              ? '…'
              : `₹${today.total.toLocaleString('en-IN')} · ${today.count} recharge${today.count === 1 ? '' : 's'}`}
          </Text>
        </Pressable>

        {/* Card taps: "Reading card…", then a banner (new card / student / blocked / other campus) */}
        <NfcOffStrip />
        <HomeCardTaps />

        <StudentSearch />

        <View style={styles.addStudent}>
          <Button title="+ Add student" onPress={() => router.push('/students/new' as Href)} />
        </View>

        <NoCardButton />

        {items.map((item) => (
          <Pressable
            key={item.title}
            disabled={!item.href}
            onPress={() => item.href && router.push(item.href)}
            style={({ pressed }) => [styles.tile, pressed && { opacity: 0.6 }]}>
            <Text style={styles.tileTitle}>{item.title}</Text>
            <Text style={styles.tileNote}>{item.note}</Text>
            {item.href ? null : <Text style={styles.soon}>Coming soon</Text>}
          </Pressable>
        ))}
        <Text style={styles.version}>{versionText()}</Text>
      </KeyboardAwareScrollView>
    </SafeAreaView>
  );
}

// ---- Search box: type an ID or a name, tap a match to open the student ----
function StudentSearch() {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Student[]>([]);
  const [lookup, setLookup] = useState<'idle' | 'searching' | 'notfound'>('idle');
  const [error, setError] = useState<string | null>(null);

  // Start empty each time Home is shown again, ready for the next student.
  useFocusEffect(
    useCallback(() => {
      setQuery('');
    }, []),
  );

  // As you type, show matching students in a drop-down list.
  useEffect(() => {
    // Only letters, numbers, spaces and dashes, so the search can't break the query.
    const q = query.trim().replace(/[^A-Za-z0-9 -]/g, '');
    setError(null);
    if (q.length < 2) {
      setMatches([]);
      return setLookup('idle');
    }
    setLookup('searching');
    let cancelled = false;
    const timer = setTimeout(async () => {
      const { data, error } = await supabase
        .from('students')
        .select('id, student_code, full_name, balance, is_blocked, blocked_reason, created_at')
        .is('deleted_at', null)
        .or(`student_code.ilike.%${q}%,full_name.ilike.%${q}%`)
        .order('student_code')
        .limit(8);
      if (cancelled) return;
      if (error) {
        setLookup('idle');
        return setError(error.message);
      }
      // An exact ID match goes to the top of the list.
      const exact = q.toUpperCase();
      const list = ((data ?? []) as Student[]).sort(
        (a, b) => Number(b.student_code === exact) - Number(a.student_code === exact),
      );
      setMatches(list);
      setLookup(list.length ? 'idle' : 'notfound');
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  function open(s: Student) {
    router.push(`/students/${s.id}` as Href);
  }

  return (
    <View style={styles.search}>
      <View style={styles.searchBox}>
        <MaterialIcons name="search" size={24} color={colors.muted} />
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Student ID or name"
          placeholderTextColor={colors.muted}
          autoCorrect={false}
          // Enter opens the top match
          onSubmitEditing={() => matches[0] && open(matches[0])}
          returnKeyType="go"
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} accessibilityLabel="Clear search" hitSlop={8}>
            <MaterialIcons name="close" size={20} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>

      {lookup === 'searching' && matches.length === 0 ? (
        <ActivityIndicator color={colors.primary} style={{ marginTop: 12 }} />
      ) : lookup === 'notfound' ? (
        <View style={styles.notFound}>
          <Text style={styles.notFoundText}>No student matches "{query.trim()}".</Text>
          <Pressable onPress={() => router.push('/students/new' as Href)}>
            <Text style={styles.addLink}>+ Add a new student</Text>
          </Pressable>
        </View>
      ) : null}
      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      {matches.length > 0 ? (
        <View style={styles.dropdown}>
          {matches.map((m, i) => (
            <Pressable
              key={m.id}
              onPress={() => open(m)}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.option,
                i > 0 && styles.optionBorder,
                (pressed || hovered) && styles.optionActive,
              ]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.optionCode}>{m.student_code}</Text>
                <Text style={styles.optionName}>{m.full_name}</Text>
              </View>
              {m.is_blocked ? <Badge text="Blocked" tone="danger" /> : null}
              <Text style={styles.optionBalance}>{prettyTokens(m.balance)}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  search: { marginBottom: 4 },
  addStudent: { marginBottom: 16 },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 2,
    borderColor: colors.primary,
    borderRadius: radius,
    paddingHorizontal: 12,
    backgroundColor: colors.card,
  },
  searchInput: { flex: 1, paddingVertical: 14, fontSize: 18, fontWeight: '600', color: colors.text },
  notFound: { marginTop: 10, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  notFoundText: { color: colors.muted },
  addLink: { color: colors.primary, fontWeight: '700' },
  errorText: { color: colors.danger, marginTop: 10 },
  dropdown: {
    marginTop: 6,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    backgroundColor: colors.card,
    overflow: 'hidden',
  },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
  optionBorder: { borderTopWidth: 1, borderTopColor: colors.border },
  optionActive: { backgroundColor: '#f0f4ff' },
  optionCode: { fontSize: 16, fontWeight: '700', color: colors.text },
  optionName: { fontSize: 14, color: colors.muted, marginTop: 1 },
  optionBalance: { fontSize: 15, fontWeight: '600', color: colors.primary, minWidth: 44, textAlign: 'right' },
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, width: '100%', maxWidth: 560, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  iconButton: { alignItems: 'center', paddingHorizontal: 6, paddingVertical: 2 },
  iconLabel: { fontSize: 11, fontWeight: '600', color: colors.primary, marginTop: 1 },
  today: {
    alignSelf: 'flex-start',
    marginBottom: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  todayText: { fontSize: 14, fontWeight: '700', color: colors.text },
  hello: { fontSize: 22, fontWeight: '700', color: colors.text },
  role: {
    alignSelf: 'flex-start',
    marginTop: 6,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    fontSize: 12,
    fontWeight: '700',
    overflow: 'hidden',
    backgroundColor: '#e6f6ec',
    color: colors.success,
  },
  logout: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: colors.card,
  },
  logoutText: { color: colors.danger, fontWeight: '600' },
  tile: {
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 18,
    marginBottom: 12,
  },
  tileTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  tileNote: { fontSize: 14, color: colors.muted, marginTop: 4 },
  soon: { fontSize: 12, color: colors.muted, marginTop: 10, fontStyle: 'italic' },
  version: { fontSize: 12, color: colors.muted, textAlign: 'center', marginTop: 16 },
});
