import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Badge, Button, Card, Message, Page } from '@/components/ui';
import { OperatorSelect } from '@/components/OperatorSelect';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';
import { prettyPhone, prettyTokens } from '@/lib/types';

// History screen: recharges, contacts added or changed, calls, and card events.
// The database rules decide what comes back: a campus sees only its own recharges and its own
// students' contacts, calls and cards; super users see everyone's.
// (2026-12-02: custom date range; "Contacts" replaces "Contact fees" since contacts are free;
// call token total; "Cards" tab.)

const PAGE_SIZE = 50;

type Tab = 'recharges' | 'contacts' | 'calls' | 'cards';
const TABS: Tab[] = ['recharges', 'contacts', 'calls', 'cards'];
const TAB_LABEL: Record<Tab, string> = { recharges: 'Recharges', contacts: 'Contacts', calls: 'Calls', cards: 'Cards' };
const EMPTY_LABEL: Record<Tab, string> = {
  recharges: 'recharges',
  contacts: 'contact changes',
  calls: 'calls',
  cards: 'card events',
};
type Range = 'today' | '7d' | '30d' | 'all' | 'custom';
const RANGES: { key: Range; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: 'all', label: 'All' },
  { key: 'custom', label: 'Custom' },
];

type Reversal = { staff_name: string; created_at: string };
type RechargeRow = {
  id: number;
  student_code: string;
  staff_name: string;
  amount: number;
  new_balance: number;
  created_at: string;
  recharge_reversals: Reversal | Reversal[] | null;
};

type ContactRow = {
  id: number;
  student_code: string;
  slot: number;
  action: 'added' | 'changed';
  contact_name: string;
  phone: string;
  previous_contact_name: string | null;
  previous_phone: string | null;
  staff_name: string;
  created_at: string;
};

type CardEventRow = {
  id: number;
  card_uid: string;
  event: 'given' | 'moved' | 'blocked' | 'freed';
  student_code: string | null;
  student_name: string | null;
  other_student_code: string | null;
  reason: string | null;
  staff_name: string;
  created_at: string;
};

type Picked = { id: string; code: string; name: string };

type Participant = { contact_slot: number | null; phone: string; outcome: string };
type CallRow = {
  id: string;
  call_type: 'audio' | 'video';
  is_conference: boolean;
  status: string;
  created_at: string;
  connected_at: string | null;
  ended_at: string | null;
  end_reason: string | null;
  minutes_charged: number;
  tokens_charged: number;
  // the student's contacts now, to show a name instead of "Contact 2" (calls don't store names)
  students: {
    student_code: string;
    full_name: string;
    student_contacts: { contact_name: string; phone: string }[] | null;
  } | null;
  kiosks: { name: string } | null;
  call_participants: Participant[];
};

// "25-12-2026" (or 25/12/2026) → that day at midnight, or null if it isn't a real date.
function parseDay(text: string) {
  const m = text.trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (!m) return null;
  const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return d.getDate() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 ? d : null;
}

function todayText() {
  const d = new Date();
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
}

// The chosen period as [start, end): ISO times, null = open. `problem` = custom dates not usable.
function rangeBounds(range: Range, from: string, to: string): { start: string | null; end: string | null; problem?: string } {
  if (range === 'all') return { start: null, end: null };
  if (range === 'custom') {
    const a = parseDay(from);
    const b = parseDay(to);
    if (!a || !b) return { start: null, end: null, problem: 'Type both dates as DD-MM-YYYY, e.g. 01-12-2026.' };
    if (a > b) return { start: null, end: null, problem: 'The "From" date must be on or before the "To" date.' };
    b.setDate(b.getDate() + 1); // up to the end of the "To" day
    return { start: a.toISOString(), end: b.toISOString() };
  }
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (range === '7d') d.setDate(d.getDate() - 6);
  if (range === '30d') d.setDate(d.getDate() - 29);
  return { start: d.toISOString(), end: null };
}

function reversalOf(r: RechargeRow): Reversal | null {
  const rev = r.recharge_reversals;
  return Array.isArray(rev) ? (rev[0] ?? null) : rev;
}

function dayLabel(iso: string) {
  return new Date(iso).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}
function timeLabel(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// "4 min 05 s" between two times
function duration(from: string, to: string) {
  const secs = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000));
  return `${Math.floor(secs / 60)} min ${String(secs % 60).padStart(2, '0')} s`;
}

export default function HistoryScreen() {
  // Super users see every campus's history and can filter by who made each entry ("Made by").
  // (The database decides what comes back.)
  const { staff } = useAuth();
  const isSuper = staff?.role === 'super_user';
  // Opened from a student's page? Then start filtered to that student.
  const params = useLocalSearchParams<{ studentId?: string; code?: string; name?: string }>();

  const [tab, setTab] = useState<Tab>('recharges');
  const [range, setRange] = useState<Range>(params.studentId ? 'all' : 'today');
  const [customFrom, setCustomFrom] = useState(todayText());
  const [customTo, setCustomTo] = useState(todayText());
  // The student picked from the drop-down (null = all students).
  const [picked, setPicked] = useState<Picked | null>(
    params.studentId ? { id: params.studentId, code: params.code ?? '', name: params.name ?? '' } : null,
  );
  const [recharges, setRecharges] = useState<RechargeRow[] | null>(null);
  const [contacts, setContacts] = useState<ContactRow[] | null>(null);
  const [calls, setCalls] = useState<CallRow[] | null>(null);
  const [cardEvents, setCardEvents] = useState<CardEventRow[] | null>(null);
  const [total, setTotal] = useState<{ count: number; cash: number } | null>(null);
  const [callTotal, setCallTotal] = useState<{ count: number; tokens: number } | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const studentId = picked?.id ?? null;
  // Super users only: show one campus's / super user's entries (null = everyone).
  const [operatorId, setOperatorId] = useState<string | null>(null);
  const bounds = rangeBounds(range, customFrom, customTo);
  const { start, end, problem } = bounds;

  const fetchPage = useCallback(
    async (from: number) => {
      if (tab === 'recharges') {
        let q = supabase
          .from('recharges')
          .select('id, student_code, staff_name, amount, new_balance, created_at, recharge_reversals(staff_name, created_at)')
          .order('created_at', { ascending: false })
          .range(from, from + PAGE_SIZE - 1);
        if (start) q = q.gte('created_at', start);
        if (end) q = q.lt('created_at', end);
        if (studentId) q = q.eq('student_id', studentId);
        if (operatorId) q = q.eq('staff_id', operatorId);
        const { data, error } = await q;
        return { rows: (data ?? []) as RechargeRow[], error };
      }
      if (tab === 'contacts') {
        let q = supabase
          .from('contact_changes')
          .select('id, student_code, slot, action, contact_name, phone, previous_contact_name, previous_phone, staff_name, created_at')
          .order('created_at', { ascending: false })
          .range(from, from + PAGE_SIZE - 1);
        if (start) q = q.gte('created_at', start);
        if (end) q = q.lt('created_at', end);
        if (studentId) q = q.eq('student_id', studentId);
        if (operatorId) q = q.eq('staff_id', operatorId);
        const { data, error } = await q;
        return { rows: (data ?? []) as ContactRow[], error };
      }
      if (tab === 'cards') {
        let q = supabase
          .from('card_events')
          .select('id, card_uid, event, student_code, student_name, other_student_code, reason, staff_name, created_at')
          .order('created_at', { ascending: false })
          .range(from, from + PAGE_SIZE - 1);
        if (start) q = q.gte('created_at', start);
        if (end) q = q.lt('created_at', end);
        // The student's own events, and a card moved away from them.
        if (studentId) q = q.or(`student_id.eq.${studentId},other_student_id.eq.${studentId}`);
        if (operatorId) q = q.eq('staff_id', operatorId);
        const { data, error } = await q;
        return { rows: (data ?? []) as CardEventRow[], error };
      }
      // Each call also brings the student's ID and name, the kiosk and who was called.
      let q = supabase
        .from('calls')
        .select(
          'id, call_type, is_conference, status, created_at, connected_at, ended_at, end_reason, ' +
            'minutes_charged, tokens_charged, students(student_code, full_name, student_contacts(contact_name, phone)), kiosks(name), ' +
            'call_participants(contact_slot, phone, outcome)',
        )
        .order('created_at', { ascending: false })
        .range(from, from + PAGE_SIZE - 1);
      if (start) q = q.gte('created_at', start);
      if (end) q = q.lt('created_at', end);
      if (studentId) q = q.eq('student_id', studentId);
      const { data, error } = await q;
      return { rows: (data ?? []) as unknown as CallRow[], error };
    },
    [tab, start, end, studentId, operatorId],
  );

  // Cash total for the whole period (not just the rows shown), leaving out undone recharges.
  const fetchTotal = useCallback(async () => {
    let q = supabase.from('recharges').select('amount, recharge_reversals(id)').limit(5000);
    if (start) q = q.gte('created_at', start);
    if (end) q = q.lt('created_at', end);
    if (studentId) q = q.eq('student_id', studentId);
    if (operatorId) q = q.eq('staff_id', operatorId);
    const { data } = await q;
    const kept = (data ?? []).filter((r: { recharge_reversals: unknown }) => {
      const rev = r.recharge_reversals;
      return Array.isArray(rev) ? rev.length === 0 : rev === null;
    }) as { amount: number }[];
    setTotal({ count: kept.length, cash: kept.reduce((s, r) => s + r.amount, 0) });
  }, [start, end, studentId, operatorId]);

  // Tokens earned from calls in the whole period (not just the rows shown).
  const fetchCallTotal = useCallback(async () => {
    let q = supabase.from('calls').select('tokens_charged').limit(5000);
    if (start) q = q.gte('created_at', start);
    if (end) q = q.lt('created_at', end);
    if (studentId) q = q.eq('student_id', studentId);
    const { data } = await q;
    const list = (data ?? []) as { tokens_charged: number }[];
    setCallTotal({ count: list.length, tokens: list.reduce((s, c) => s + Number(c.tokens_charged), 0) });
  }, [start, end, studentId]);

  // Reload when the screen is shown, and (after a short pause) when a filter changes.
  useFocusEffect(
    useCallback(() => {
      if (problem) return; // custom dates not filled in correctly yet
      let cancelled = false;
      setError(null);
      const timer = setTimeout(async () => {
        const { rows, error } = await fetchPage(0);
        if (cancelled) return;
        if (error) return setError(error.message);
        if (tab === 'recharges') {
          setRecharges(rows as RechargeRow[]);
          fetchTotal();
        } else if (tab === 'contacts') setContacts(rows as ContactRow[]);
        else if (tab === 'cards') setCardEvents(rows as CardEventRow[]);
        else {
          setCalls(rows as CallRow[]);
          fetchCallTotal();
        }
        setHasMore(rows.length === PAGE_SIZE);
      }, 250);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [fetchPage, fetchTotal, fetchCallTotal, tab, problem]),
  );

  const rows: { id: number | string; created_at: string }[] | null =
    tab === 'recharges' ? recharges : tab === 'contacts' ? contacts : tab === 'cards' ? cardEvents : calls;

  async function loadMore() {
    const shown = rows ?? [];
    setLoadingMore(true);
    const { rows: more, error } = await fetchPage(shown.length);
    setLoadingMore(false);
    if (error) return setError(error.message);
    if (tab === 'recharges') setRecharges([...(recharges ?? []), ...(more as RechargeRow[])]);
    else if (tab === 'contacts') setContacts([...(contacts ?? []), ...(more as ContactRow[])]);
    else if (tab === 'cards') setCardEvents([...(cardEvents ?? []), ...(more as CardEventRow[])]);
    else setCalls([...(calls ?? []), ...(more as CallRow[])]);
    setHasMore(more.length === PAGE_SIZE);
  }

  function switchTab(t: Tab) {
    if (t === tab) return;
    setHasMore(false);
    setTab(t);
  }

  const NOTE: Record<Tab, string> = {
    recharges: 'Showing only recharges you made.',
    contacts: 'Showing contacts of this campus’s students.',
    calls: '',
    cards: 'Showing cards of this campus’s students.',
  };

  return (
    <Page>
      {/* Recharges | Contacts | Calls | Cards */}
      <View style={styles.tabs}>
        {TABS.map((t) => (
          <Pressable key={t} onPress={() => switchTab(t)} style={[styles.tab, tab === t && styles.tabOn]}>
            <Text style={[styles.tabText, tab === t && styles.tabTextOn]}>{TAB_LABEL[t]}</Text>
          </Pressable>
        ))}
      </View>

      {/* Filters */}
      <StudentFilter picked={picked} onPick={setPicked} />
      <View style={styles.ranges}>
        {RANGES.map((r) => (
          <Pressable key={r.key} onPress={() => setRange(r.key)} style={[styles.range, range === r.key && styles.rangeOn]}>
            <Text style={[styles.rangeText, range === r.key && styles.rangeTextOn]}>{r.label}</Text>
          </Pressable>
        ))}
      </View>
      {range === 'custom' ? (
        <View style={styles.dates}>
          <View style={{ flex: 1 }}>
            <Text style={styles.dateLabel}>From</Text>
            <TextInput
              style={styles.dateInput}
              value={customFrom}
              onChangeText={setCustomFrom}
              placeholder="DD-MM-YYYY"
              placeholderTextColor={colors.muted}
              keyboardType="numbers-and-punctuation"
              maxLength={10}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.dateLabel}>To</Text>
            <TextInput
              style={styles.dateInput}
              value={customTo}
              onChangeText={setCustomTo}
              placeholder="DD-MM-YYYY"
              placeholderTextColor={colors.muted}
              keyboardType="numbers-and-punctuation"
              maxLength={10}
            />
          </View>
        </View>
      ) : null}
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}

      {tab === 'calls' ? null : isSuper ? (
        <View style={{ marginTop: 4, marginBottom: 6 }}>
          <OperatorSelect label="Made by" value={operatorId} onChange={setOperatorId} noneLabel="Everyone" />
        </View>
      ) : (
        <Text style={styles.note}>{NOTE[tab]}</Text>
      )}

      <Message text={error} />

      {tab === 'recharges' && total && recharges && !problem ? (
        <Card>
          <Text style={styles.totalBig}>₹{total.cash}</Text>
          <Text style={styles.totalSmall}>
            {total.count} recharge{total.count === 1 ? '' : 's'} (undone ones not counted)
          </Text>
        </Card>
      ) : null}

      {tab === 'calls' && callTotal && calls && !problem ? (
        <Card>
          <Text style={styles.totalBig}>{prettyTokens(callTotal.tokens)} tokens</Text>
          <Text style={styles.totalSmall}>
            from calls · {callTotal.count} call{callTotal.count === 1 ? '' : 's'} in this period
          </Text>
        </Card>
      ) : null}

      {problem ? null : rows === null ? (
        <ActivityIndicator color={colors.primary} style={{ marginTop: 24 }} />
      ) : rows.length === 0 ? (
        <Text style={styles.empty}>No {EMPTY_LABEL[tab]} for this filter.</Text>
      ) : (
        <>
          {rows.map((row, i) => {
            const prev = rows[i - 1];
            const newDay = !prev || dayLabel(prev.created_at) !== dayLabel(row.created_at);
            return (
              <View key={row.id}>
                {newDay ? <Text style={styles.day}>{dayLabel(row.created_at)}</Text> : null}
                {tab === 'recharges' ? (
                  <RechargeItem r={row as RechargeRow} showStaff={isSuper} />
                ) : tab === 'contacts' ? (
                  <ContactItem c={row as ContactRow} />
                ) : tab === 'cards' ? (
                  <CardEventItem e={row as CardEventRow} />
                ) : (
                  <CallItem c={row as CallRow} />
                )}
              </View>
            );
          })}
          {hasMore ? <Button title="Load more" variant="secondary" onPress={loadMore} busy={loadingMore} /> : null}
        </>
      )}
    </Page>
  );
}

// ---- Search a student by ID or name, with a drop-down list (like the Recharge screen) ----
type Match = { id: string; student_code: string; full_name: string; deleted_at: string | null };

function StudentFilter({ picked, onPick }: { picked: Picked | null; onPick: (p: Picked | null) => void }) {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Match[]>([]);
  const [lookup, setLookup] = useState<'idle' | 'searching' | 'notfound'>('idle');

  useEffect(() => {
    // Only letters, numbers, spaces and dashes, so the search can't break the query.
    const q = query.trim().replace(/[^A-Za-z0-9 -]/g, '');
    if (q.length < 2) {
      setMatches([]);
      return setLookup('idle');
    }
    setLookup('searching');
    let cancelled = false;
    const timer = setTimeout(async () => {
      // Deleted students are included: their history still matters.
      const { data } = await supabase
        .from('students')
        .select('id, student_code, full_name, deleted_at')
        .or(`student_code.ilike.%${q}%,full_name.ilike.%${q}%`)
        .order('student_code')
        .limit(8);
      if (cancelled) return;
      const exact = q.toUpperCase();
      const list = ((data ?? []) as Match[]).sort(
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

  function pick(m: Match) {
    onPick({ id: m.id, code: m.student_code, name: m.full_name });
    setQuery('');
    setMatches([]);
  }

  if (picked) {
    return (
      <View style={styles.chip}>
        <View style={{ flex: 1 }}>
          <Text style={styles.chipCode}>{picked.code}</Text>
          {picked.name ? <Text style={styles.chipName}>{picked.name}</Text> : null}
        </View>
        <Pressable onPress={() => onPick(null)} style={styles.chipClear}>
          <Text style={styles.chipClearText}>All students</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View>
      <TextInput
        style={styles.search}
        value={query}
        onChangeText={setQuery}
        placeholder="Filter by student ID or name (optional)"
        placeholderTextColor={colors.muted}
        autoCorrect={false}
        // Enter picks the top match
        onSubmitEditing={() => matches[0] && pick(matches[0])}
      />
      {lookup === 'searching' && matches.length === 0 ? (
        <ActivityIndicator color={colors.primary} style={{ marginTop: 10 }} />
      ) : lookup === 'notfound' ? (
        <Text style={styles.note}>No student matches "{query.trim()}".</Text>
      ) : null}
      {matches.length > 0 ? (
        <View style={styles.dropdown}>
          {matches.map((m, i) => (
            <Pressable
              key={m.id}
              onPress={() => pick(m)}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.option,
                i > 0 && styles.optionBorder,
                (pressed || hovered) && styles.optionActive,
              ]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.optionCode}>{m.student_code}</Text>
                <Text style={styles.optionName}>{m.full_name}</Text>
              </View>
              {m.deleted_at ? <Badge text="Deleted" /> : null}
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function RechargeItem({ r, showStaff }: { r: RechargeRow; showStaff: boolean }) {
  const rev = reversalOf(r);
  return (
    <View style={styles.item}>
      <View style={{ flex: 1 }}>
        <Text style={[styles.itemCode, rev && styles.struck]}>{r.student_code}</Text>
        <Text style={styles.itemSub}>
          {timeLabel(r.created_at)}
          {showStaff ? ` · by ${r.staff_name}` : ''}
          {rev ? '' : ` · new balance ${prettyTokens(r.new_balance)}`}
        </Text>
        {rev ? (
          <Text style={styles.itemSub}>
            Undone at {timeLabel(rev.created_at)} by {rev.staff_name} · ₹{r.amount} given back
          </Text>
        ) : null}
      </View>
      {rev ? (
        <View style={{ alignItems: 'flex-end', gap: 6 }}>
          <Badge text="Undone" />
          <Text style={[styles.plus, styles.struck]}>+{r.amount}</Text>
        </View>
      ) : (
        <Text style={styles.plus}>+{r.amount}</Text>
      )}
    </View>
  );
}

// A contact added (empty slot) or changed (new number in a slot).
function ContactItem({ c }: { c: ContactRow }) {
  return (
    <View style={styles.item}>
      <View style={{ flex: 1 }}>
        <Text style={styles.itemCode}>{c.student_code}</Text>
        <Text style={styles.itemSub}>
          Contact {c.slot}: {c.contact_name} ({prettyPhone(c.phone)})
        </Text>
        {c.action === 'changed' && c.previous_phone ? (
          <Text style={styles.itemSub}>
            was {c.previous_contact_name} ({prettyPhone(c.previous_phone)})
          </Text>
        ) : null}
        <Text style={styles.itemSub}>
          {timeLabel(c.created_at)} · by {c.staff_name}
        </Text>
      </View>
      <Badge text={c.action === 'added' ? 'Added' : 'Changed'} tone={c.action === 'added' ? 'success' : 'neutral'} />
    </View>
  );
}

const CARD_EVENT: Record<CardEventRow['event'], { text: string; tone: 'neutral' | 'danger' | 'success' }> = {
  given: { text: 'New card', tone: 'success' },
  moved: { text: 'Moved', tone: 'neutral' },
  blocked: { text: 'Blocked', tone: 'danger' },
  freed: { text: 'Freed', tone: 'neutral' },
};

// What happened to a card: given, moved from another student, blocked (lost/damaged),
// or freed because its student was deleted.
function CardEventItem({ e }: { e: CardEventRow }) {
  const look = CARD_EVENT[e.event];
  const what =
    e.event === 'given'
      ? `Card ${e.card_uid} given`
      : e.event === 'moved'
        ? `Card ${e.card_uid} moved here from ${e.other_student_code ?? 'another student'}`
        : e.event === 'blocked'
          ? `Card ${e.card_uid} blocked${e.reason ? ` (${e.reason})` : ''}`
          : `Card ${e.card_uid} freed (student deleted)`;
  return (
    <View style={styles.item}>
      <View style={{ flex: 1 }}>
        <Text style={styles.itemCode}>
          {e.student_code ?? '?'}
          {e.student_name ? <Text style={styles.itemName}> {e.student_name}</Text> : null}
        </Text>
        <Text style={styles.itemSub}>{what}</Text>
        <Text style={styles.itemSub}>
          {timeLabel(e.created_at)} · by {e.staff_name}
        </Text>
      </View>
      <Badge text={look.text} tone={look.tone} />
    </View>
  );
}

const STATUS: Record<string, { text: string; tone: 'neutral' | 'danger' | 'success' }> = {
  ringing: { text: 'Ringing', tone: 'neutral' },
  connected: { text: 'In call', tone: 'success' },
  ended: { text: 'Ended', tone: 'neutral' },
  missed: { text: 'Missed', tone: 'danger' },
  failed: { text: 'Failed', tone: 'danger' },
};

function CallItem({ c }: { c: CallRow }) {
  const status = STATUS[c.status] ?? { text: c.status, tone: 'neutral' as const };
  // Match each person called to the student's contacts by phone number. If that number
  // is no longer a contact, show the number itself.
  const contacts = c.students?.student_contacts ?? [];
  const who = c.call_participants
    .map((p) => contacts.find((k) => k.phone === p.phone)?.contact_name ?? prettyPhone(p.phone))
    .join(', ');
  return (
    <View style={styles.item}>
      <View style={{ flex: 1 }}>
        <Text style={styles.itemCode}>
          {c.students?.student_code ?? '?'}
          <Text style={styles.itemName}> {c.students?.full_name ?? ''}</Text>
        </Text>
        <Text style={styles.itemSub}>
          {timeLabel(c.created_at)} · {c.call_type === 'video' ? 'Video' : 'Audio'}
          {c.is_conference ? ' conference' : ''}
          {who ? ` · ${who}` : ''}
        </Text>
        <Text style={styles.itemSub}>
          {c.connected_at && c.ended_at ? duration(c.connected_at, c.ended_at) : 'Not connected'}
          {c.kiosks ? ` · ${c.kiosks.name}` : ''}
          {c.end_reason ? ` · ${c.end_reason.replace(/_/g, ' ')}` : ''}
        </Text>
      </View>
      <View style={{ alignItems: 'flex-end', gap: 6 }}>
        <Badge text={status.text} tone={status.tone} />
        <Text style={styles.minus}>
          {Number(c.tokens_charged) > 0 ? `−${prettyTokens(c.tokens_charged)}` : '0'}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  tabs: {
    flexDirection: 'row',
    backgroundColor: '#e6eaf0',
    borderRadius: radius,
    padding: 4,
    marginBottom: 12,
  },
  tab: { flex: 1, paddingVertical: 10, borderRadius: 9, alignItems: 'center' },
  tabOn: { backgroundColor: colors.card },
  tabText: { fontSize: 14, fontWeight: '600', color: colors.muted },
  tabTextOn: { color: colors.primary, fontWeight: '700' },
  search: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: colors.text,
    backgroundColor: '#fff',
  },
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
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#f0f4ff',
    borderWidth: 1,
    borderColor: '#cfdcff',
  },
  chipCode: { fontSize: 16, fontWeight: '700', color: colors.text },
  chipName: { fontSize: 14, color: colors.muted, marginTop: 1 },
  chipClear: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  chipClearText: { color: colors.primary, fontWeight: '700', fontSize: 13 },
  ranges: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10, marginBottom: 6 },
  range: {
    flexGrow: 1,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    alignItems: 'center',
  },
  rangeOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  rangeText: { fontSize: 14, fontWeight: '600', color: colors.text },
  rangeTextOn: { color: colors.primaryText },
  dates: { flexDirection: 'row', gap: 10, marginTop: 4, marginBottom: 4 },
  dateLabel: { fontSize: 13, fontWeight: '600', color: colors.muted, marginBottom: 4 },
  dateInput: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: colors.text,
    backgroundColor: '#fff',
  },
  problem: { fontSize: 13, color: colors.danger, marginTop: 4, marginBottom: 4 },
  note: { fontSize: 13, color: colors.muted, marginTop: 6, marginBottom: 6 },
  totalBig: { fontSize: 30, fontWeight: '800', color: colors.success },
  totalSmall: { fontSize: 14, color: colors.muted, marginTop: 2 },
  empty: { color: colors.muted, textAlign: 'center', marginTop: 24 },
  day: { fontSize: 13, fontWeight: '700', color: colors.muted, marginTop: 14, marginBottom: 6 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
  },
  itemCode: { fontSize: 16, fontWeight: '700', color: colors.text },
  itemName: { fontSize: 14, fontWeight: '400', color: colors.muted },
  itemSub: { fontSize: 13, color: colors.muted, marginTop: 2 },
  plus: { fontSize: 18, fontWeight: '800', color: colors.success },
  minus: { fontSize: 15, fontWeight: '700', color: colors.danger },
  struck: { textDecorationLine: 'line-through', color: colors.muted },
});
