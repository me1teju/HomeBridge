import { MaterialIcons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';
import Svg, { Circle, Line, Path, Text as SvgText } from 'react-native-svg';
import { Card, Message, Page } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';
import { listZones, type Zone as ZoneInfo } from '@/lib/zones';

// Insights (super users): where money comes from and how busy / healthy the kiosks are,
// to spot bottlenecks. Everything is counted on the server by super_insights(from, to, zones)
// and super_spend_per_student(from, to, zones) (migrations 20261120164928 … 20261120172602),
// in India days, both ends included. ONE filter bar at the top (time + zones) applies to
// every chart; no zones ticked = All zones (the default).
// Chart rules (dataviz skill): colours in a fixed order (app blue, orange, green; checked
// colour-blind safe against the white card with the skill's validator); status is always
// icon + word, never colour alone; tap (or drag on the line chart) to read exact numbers.

const SERIES_2 = '#eb6834'; // orange
const SERIES_3 = '#1baf7a'; // green: a bit light on white, so it always has printed labels + a table
const GRID = '#e1e0d9';
const AXIS = '#898781';
const ONLINE_MINUTES = 5; // same as ACTIVE_MINUTES in app/kiosks/index.tsx
const MAX_DAYS = 366; // same as the server

type Money = { recharged: number; reversed: number; fees: number; call_tokens: number };
type Day = Money & { day: string };
type HourMoney = Money & { hour: number };
type Kind = { kind: 'audio' | 'video' | 'conference'; calls: number; answered: number; talk_minutes: number; tokens: number };
type Zone = {
  id: string;
  name: string;
  login_id: string | null;
  role: string;
  is_active: boolean;
  recharges: number;
  recharged: number;
  undos: number;
  reversed: number;
};
type Kiosk = {
  id: string;
  name: string;
  location: string | null;
  is_enabled: boolean;
  last_seen_at: string | null;
  zone_name: string | null;
  zone_login: string | null;
  calls: number;
  answered: number;
  talk_minutes: number;
  tokens: number;
};
type Hour = { hour: number; calls: number; answered: number };
type Insights = {
  now: string;
  days: number;
  from_day: string;
  to_day: string;
  money: {
    recharged: number;
    recharges: number;
    reversed: number;
    undos: number;
    fees: number;
    call_tokens: number;
    per_day: Day[];
    per_hour: HourMoney[];
    by_kind: Kind[];
    per_zone: Zone[];
  };
  kiosks: { per_kiosk: Kiosk[]; by_hour: Hour[] };
};

// ── Numbers and dates ("YYYY-MM-DD" strings in India time; read as text, so the phone's
//    own time zone can't shift a day) ──
const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const tokens = (n: number) => (Number.isInteger(n) ? n : Math.round(n * 10) / 10).toLocaleString('en-IN');
const percent = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '–');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const dayLabel = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const dayLabelYear = (d: string) => `${dayLabel(d)} ${d.slice(0, 4)}`;
const todayIndia = () => new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const daysFromTo = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000) + 1;
const hourName = (h: number) => (h % 12 === 0 ? 12 : h % 12) + (h < 12 ? ' am' : ' pm');
const hourRange = (h: number) => `${hourName(h)}–${hourName((h + 1) % 24)}`;
const minutesText = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

type RangeKey = 'today' | '7' | '30' | 'custom';
type Range = { key: RangeKey; from: string; to: string };
const PRESETS: { key: Exclude<RangeKey, 'custom'>; label: string; days: number }[] = [
  { key: 'today', label: 'Today', days: 1 },
  { key: '7', label: '7 days', days: 7 },
  { key: '30', label: '30 days', days: 30 },
];
const preset = (key: Exclude<RangeKey, 'custom'>): Range => {
  const to = todayIndia();
  const days = PRESETS.find((p) => p.key === key)!.days;
  return { key, from: addDays(to, -(days - 1)), to };
};

export default function InsightsScreen() {
  const [range, setRange] = useState<Range>(() => preset('today')); // owner: open on Today
  const [picking, setPicking] = useState(false);
  const [data, setData] = useState<Insights | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [zones, setZones] = useState<string[]>([]); // ticked zone ids; empty = All zones
  const [allZones, setAllZones] = useState<ZoneInfo[]>([]);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      setLoading(true);
      supabase
        .rpc('super_insights', { p_from: range.from, p_to: range.to, p_zones: zones.length ? zones : null })
        .then(({ data: d, error: e }) => {
          if (cancelled) return;
          setLoading(false);
          setError(e ? e.message : null);
          if (!e) setData(d as Insights);
        });
      return () => {
        cancelled = true;
      };
    }, [range, zones]),
  );

  // The zone list for the dropdown (every zone, whatever is ticked).
  useFocusEffect(
    useCallback(() => {
      listZones().then((r) => r.zones && setAllZones(r.zones));
    }, []),
  );

  return (
    <Page>
      <View style={styles.rangeRow}>
        {PRESETS.map((p) => (
          <Chip
            key={p.key}
            label={p.label}
            on={range.key === p.key && !picking}
            onPress={() => {
              setPicking(false);
              setRange(preset(p.key));
            }}
          />
        ))}
        <Chip label="Custom…" on={range.key === 'custom' || picking} onPress={() => setPicking(!picking)} />
      </View>
      <ZoneDropdown all={allZones} picked={zones} onChange={setZones} />
      {picking ? (
        <RangePicker
          initial={range}
          onCancel={() => setPicking(false)}
          onPick={(from, to) => {
            setPicking(false);
            setRange({ key: 'custom', from, to });
          }}
        />
      ) : null}
      <View style={styles.showing}>
        <Text style={styles.showingText}>
          {data
            ? data.days === 1
              ? `Showing ${dayLabelYear(data.from_day)}`
              : `Showing ${dayLabel(data.from_day)} – ${dayLabelYear(data.to_day)} (${data.days} days)`
            : ' '}
          {data ? ` · ${zoneSummary(allZones, zones)}` : ''}
        </Text>
        {loading ? <ActivityIndicator color={colors.primary} /> : null}
      </View>
      <Message text={error} />
      {data ? (
        <>
          <MoneySection data={data} zones={zones} allZones={allZones} />
          <KioskSection data={data} />
        </>
      ) : null}
    </Page>
  );
}

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.chip, on && styles.chipOn]}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}>
      <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

// ───────────────────────── Zones: a dropdown with tick boxes ─────────────────────────
// "All zones" is ticked by default (= nothing else ticked). Ticking a zone unticks "All zones";
// unticking the last zone goes back to "All zones". Nothing reloads until "Show".

function zoneSummary(all: ZoneInfo[], picked: string[]) {
  if (picked.length === 0) return 'All campuses';
  const ids = picked.map((id) => all.find((z) => z.id === id)?.login_id ?? '?');
  return ids.length <= 2 ? ids.join(', ') : `${ids.length} campuses`;
}

function ZoneDropdown({ all, picked, onChange }: { all: ZoneInfo[]; picked: string[]; onChange: (ids: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>(picked);
  const toggle = (id: string) => setDraft((d) => (d.includes(id) ? d.filter((x) => x !== id) : [...d, id]));

  return (
    <>
      <Pressable
        onPress={() => {
          setDraft(picked);
          setOpen(true);
        }}
        style={({ pressed }) => [styles.dropdown, pressed && { opacity: 0.7 }]}
        accessibilityRole="button"
        accessibilityLabel={`Campuses: ${zoneSummary(all, picked)}. Change`}>
        <MaterialIcons name="place" size={18} color={colors.primary} />
        <Text style={styles.dropdownText} numberOfLines={1}>
          Campuses: <Text style={{ fontWeight: '700' }}>{zoneSummary(all, picked)}</Text>
        </Text>
        <MaterialIcons name="arrow-drop-down" size={24} color={colors.text} />
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          {/* Inner Pressable stops a tap on the list from closing it. */}
          <Pressable style={styles.sheet} onPress={() => {}}>
            <Text style={styles.sheetTitle}>Choose campuses</Text>
            <ScrollView style={{ maxHeight: 360 }}>
              <CheckRow label="All campuses" checked={draft.length === 0} onPress={() => setDraft([])} bold />
              {all.map((z) => (
                <CheckRow
                  key={z.id}
                  label={`${z.login_id} · ${z.name}`}
                  note={z.is_active ? undefined : 'blocked'}
                  checked={draft.includes(z.id)}
                  onPress={() => toggle(z.id)}
                />
              ))}
              {all.length === 0 ? <Text style={styles.empty}>No campuses yet.</Text> : null}
            </ScrollView>
            <Text style={styles.pickerNote}>
              With campuses chosen, every chart shows only their recharges and their kiosks' calls (recharges by super
              users are left out).
            </Text>
            <View style={styles.pickerButtons}>
              <Pressable onPress={() => setOpen(false)} style={[styles.chip, { paddingHorizontal: 18 }]}>
                <Text style={styles.chipText}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setOpen(false);
                  onChange(draft);
                }}
                style={[styles.chip, styles.chipOn, { paddingHorizontal: 18 }]}>
                <Text style={[styles.chipText, styles.chipTextOn]}>Show</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

function CheckRow({
  label,
  note,
  checked,
  onPress,
  bold,
}: {
  label: string;
  note?: string;
  checked: boolean;
  onPress: () => void;
  bold?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.checkRow, pressed && { backgroundColor: colors.background }]}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}>
      <MaterialIcons name={checked ? 'check-box' : 'check-box-outline-blank'} size={22} color={checked ? colors.primary : colors.muted} />
      <Text style={[styles.checkLabel, bold && { fontWeight: '700' }]} numberOfLines={1}>
        {label}
      </Text>
      {note ? <Text style={styles.checkNote}>{note}</Text> : null}
    </Pressable>
  );
}

// ───────────────────────── Custom range: a small calendar ─────────────────────────
// Tap the first day, then the last day (tap one day twice for a single day). Future days
// can't be picked. Plain boxes, so it works the same on phones and in the browser.

function RangePicker({
  initial,
  onPick,
  onCancel,
}: {
  initial: Range;
  onPick: (from: string, to: string) => void;
  onCancel: () => void;
}) {
  const today = todayIndia();
  const [start, setStart] = useState<string | null>(initial.key === 'custom' ? initial.from : null);
  const [end, setEnd] = useState<string | null>(initial.key === 'custom' ? initial.to : null);
  const [month, setMonth] = useState(() => (initial.key === 'custom' ? initial.to : today).slice(0, 7)); // "2026-11"

  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7)); // 1..12
  const first = `${month}-01`;
  const daysInMonth = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first
  const cells: (string | null)[] = [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
  ];
  const shiftMonth = (n: number) => {
    const d = new Date(Date.UTC(year, mon - 1 + n, 1));
    setMonth(d.toISOString().slice(0, 7));
  };
  const canGoForward = month < today.slice(0, 7);

  const tap = (d: string) => {
    if (!start || end) {
      setStart(d);
      setEnd(null);
    } else if (d < start) {
      setStart(d);
    } else {
      setEnd(d);
    }
  };
  const last = end ?? start;
  const count = start && last ? daysFromTo(start, last) : 0;
  const tooLong = count > MAX_DAYS;

  return (
    <View style={styles.picker}>
      <View style={styles.pickerHead}>
        <Pressable onPress={() => shiftMonth(-1)} hitSlop={10} accessibilityLabel="Previous month">
          <MaterialIcons name="chevron-left" size={26} color={colors.primary} />
        </Pressable>
        <Text style={styles.pickerMonth}>
          {MONTHS_LONG[mon - 1]} {year}
        </Text>
        <Pressable
          onPress={() => canGoForward && shiftMonth(1)}
          disabled={!canGoForward}
          hitSlop={10}
          accessibilityLabel="Next month">
          <MaterialIcons name="chevron-right" size={26} color={canGoForward ? colors.primary : colors.border} />
        </Pressable>
      </View>
      <View style={styles.week}>
        {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((w) => (
          <Text key={w} style={styles.weekDay}>
            {w}
          </Text>
        ))}
      </View>
      <View style={styles.grid}>
        {cells.map((d, i) => {
          if (!d) return <View key={`e${i}`} style={styles.cell} />;
          const future = d > today;
          const edge = d === start || d === last;
          const inside = !!start && !!last && d > start && d < last;
          return (
            <Pressable
              key={d}
              disabled={future}
              onPress={() => tap(d)}
              style={[styles.cell, inside && styles.cellInside, edge && styles.cellEdge]}
              accessibilityLabel={dayLabelYear(d)}
              accessibilityState={{ selected: edge || inside, disabled: future }}>
              <Text style={[styles.cellText, future && styles.cellFuture, edge && styles.cellTextEdge]}>
                {Number(d.slice(8, 10))}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={[styles.pickerNote, tooLong && { color: colors.danger }]}>
        {!start
          ? 'Tap the first day.'
          : tooLong
            ? `That is ${count} days. Please choose at most ${MAX_DAYS}.`
            : !end
              ? `From ${dayLabelYear(start)}. Now tap the last day (or Show for one day).`
              : `${dayLabel(start)} – ${dayLabelYear(end)} (${plural(count, 'day')})`}
      </Text>
      <View style={styles.pickerButtons}>
        <Pressable onPress={onCancel} style={[styles.chip, { paddingHorizontal: 18 }]}>
          <Text style={styles.chipText}>Cancel</Text>
        </Pressable>
        <Pressable
          disabled={!start || tooLong}
          onPress={() => start && onPick(start, last ?? start)}
          style={[styles.chip, styles.chipOn, { paddingHorizontal: 18 }, (!start || tooLong) && { opacity: 0.4 }]}>
          <Text style={[styles.chipText, styles.chipTextOn]}>Show</Text>
        </Pressable>
      </View>
    </View>
  );
}

// ───────────────────────── Money ─────────────────────────


// Days in groups of 7 from the first day (the last group can be shorter).
function weeks<T extends { day: string }>(days: T[]): { label: string; days: T[] }[] {
  const out: { label: string; days: T[] }[] = [];
  for (let i = 0; i < days.length; i += 7) {
    const w = days.slice(i, i + 7);
    out.push({ label: `${dayLabel(w[0].day)} – ${dayLabel(w[w.length - 1].day)}`, days: w });
  }
  return out;
}

// 1 day → per hour; up to 31 days → per day; longer → per week (so lines stay readable).
function moneyPoints(data: Insights): { points: LinePoint[]; unit: string } {
  const m = data.money;
  if (data.days === 1) {
    return {
      unit: 'hour',
      points: m.per_hour.map((h) => ({ label: hourRange(h.hour), values: [h.recharged - h.reversed, h.call_tokens] })),
    };
  }
  if (data.days <= 31) {
    return {
      unit: 'day',
      points: m.per_day.map((d) => ({ label: dayLabel(d.day), values: [d.recharged - d.reversed, d.call_tokens] })),
    };
  }
  return {
    unit: 'week',
    points: weeks(m.per_day).map((w) => ({
      label: w.label,
      values: [w.days.reduce((s, d) => s + d.recharged - d.reversed, 0), w.days.reduce((s, d) => s + d.call_tokens, 0)],
    })),
  };
}

function MoneySection({ data, zones, allZones }: { data: Insights; zones: string[]; allZones: ZoneInfo[] }) {
  const m = data.money;
  const net = m.recharged - m.reversed;
  const used = m.call_tokens + m.fees;
  const zoneMax = Math.max(1, ...m.per_zone.map((z) => z.recharged - z.reversed));
  const { points, unit } = moneyPoints(data);
  const axis: [string, string] =
    data.days === 1 ? [hourName(0), hourName(23)] : [dayLabel(data.from_day), dayLabel(data.to_day)];

  return (
    <>
      <Text style={styles.section}>Money</Text>
      <View style={styles.tiles}>
        <Tile label="Cash recharged" value={rupees(net)} note={`${m.recharges - m.undos} recharges, after undos`} />
        <Tile label="Spent by students" value={tokens(used)} note={`${tokens(m.call_tokens)} on calls · ${tokens(m.fees)} contact fees`} />
        <Tile
          label="Undone recharges"
          value={`${m.undos}`}
          note={m.recharges > 0 ? `${percent(m.undos, m.recharges)} of recharges · ${rupees(m.reversed)}` : 'No recharges yet'}
        />
      </View>

      <Card title={`Cash in vs spent on calls, per ${unit}`}>
        <Text style={styles.help}>
          1 token = ₹1, so both lines share one scale. Cash far above spending = balance piling up unused. Tap or drag on
          the chart to read a {unit}.
        </Text>
        <LineChart
          points={points}
          axis={axis}
          yFormat={rupees}
          summaryTitle="Total"
          summary={[m.recharged - m.reversed, m.call_tokens]}
          series={[
            { name: 'Cash in', color: colors.primary, format: (n) => rupees(n ?? 0) },
            { name: 'Spent on calls', color: SERIES_2, format: (n) => tokens(n ?? 0) },
          ]}
        />
      </Card>

      <SpendPerStudent data={data} zones={zones} allZones={allZones} />

      <CardResets data={data} zones={zones} />

      <Card title="Tokens spent, by kind of call">
        <Text style={styles.help}>
          Split by time: minutes with two or more family members count as Conference, minutes with one count as Audio or
          Video. A call that was both (e.g. 10 min 1-to-1, then a parent added) counts in both rows.
        </Text>
        <KindSplit kinds={m.by_kind} />
      </Card>

      <Card title="Recharges by campus">
        <Text style={styles.help}>
          Cash after undos. Many undos can mean mistakes at that desk (wrong student or amount).
        </Text>
        {m.per_zone.length === 0 ? <Text style={styles.empty}>No campuses yet.</Text> : null}
        {m.per_zone.map((z) => {
          const zNet = z.recharged - z.reversed;
          return (
            <View key={z.id} style={styles.listRow}>
              <View style={styles.listHead}>
                <Text style={styles.listName} numberOfLines={1}>
                  {z.role === 'super_user' ? `${z.name} (super user)` : `${z.login_id ?? ''} · ${z.name}`}
                </Text>
                <Text style={styles.listValue}>{rupees(zNet)}</Text>
              </View>
              <HBar fraction={zNet / zoneMax} />
              <Text style={styles.listNote}>
                {plural(z.recharges, 'recharge')}
                {z.undos > 0 ? ` · ${z.undos} undone (${percent(z.undos, z.recharges)}, ${rupees(z.reversed)})` : ' · no undos'}
                {!z.is_active ? ' · campus blocked' : ''}
              </Text>
            </View>
          );
        })}
      </Card>
    </>
  );
}

// ── Tokens reset to 0 by card changes (owner, 2026-12-02) ──
// Moving a card to another student resets BOTH students' tokens; replacing a lost or damaged
// card resets that student's tokens. Each reset is a card_token_resets row (super users read
// them all). Same period (India days) and campus choice as the rest of Insights.
type CardReset = {
  id: number;
  student_code: string;
  student_name: string;
  reason: 'card_moved' | 'card_replaced';
  tokens_removed: number;
  staff_name: string;
  created_at: string;
};

function CardResets({ data, zones }: { data: Insights; zones: string[] }) {
  const [rows, setRows] = useState<CardReset[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // India days → times: from the start of from_day to the start of the day after to_day.
    let q = supabase
      .from('card_token_resets')
      .select('id, student_code, student_name, reason, tokens_removed, staff_name, created_at')
      .gte('created_at', `${data.from_day}T00:00:00+05:30`)
      .lt('created_at', `${addDays(data.to_day, 1)}T00:00:00+05:30`)
      .order('created_at', { ascending: false })
      .limit(5000);
    if (zones.length) q = q.in('zone_id', zones);
    q.then(({ data: d, error: e }) => {
      if (cancelled) return;
      setError(e ? e.message : null);
      if (!e) setRows((d ?? []) as CardReset[]);
    });
    return () => {
      cancelled = true;
    };
  }, [data.from_day, data.to_day, zones]);

  const sum = (list: CardReset[]) => list.reduce((s, r) => s + Number(r.tokens_removed), 0);
  const moved = (rows ?? []).filter((r) => r.reason === 'card_moved');
  const replaced = (rows ?? []).filter((r) => r.reason === 'card_replaced');

  return (
    <Card title="Tokens reset by card changes">
      <Text style={styles.help}>
        Moving a card to another student resets both students' tokens to 0; replacing a lost or damaged card resets that
        student's tokens to 0. These tokens are gone (not refunded).
      </Text>
      <Message text={error} />
      {rows === null && !error ? <ActivityIndicator color={colors.primary} style={{ alignSelf: 'flex-start' }} /> : null}
      {rows ? (
        <>
          <View style={styles.tiles}>
            <Tile label="Tokens reset" value={tokens(sum(rows))} note={plural(rows.length, 'reset')} />
            <Tile label="Cards moved" value={tokens(sum(moved))} note={plural(moved.length, 'student reset')} />
            <Tile label="Cards replaced" value={tokens(sum(replaced))} note={plural(replaced.length, 'student reset')} />
          </View>
          {rows.length === 0 ? <Text style={styles.empty}>No card resets in this period.</Text> : null}
          {rows.slice(0, 10).map((r) => (
            <View key={r.id} style={styles.listRow}>
              <View style={styles.listHead}>
                <Text style={styles.listName} numberOfLines={1}>
                  {r.student_code} · {r.student_name}
                </Text>
                <Text style={styles.listValue}>{tokens(Number(r.tokens_removed))}</Text>
              </View>
              <Text style={styles.listNote}>
                {r.reason === 'card_moved' ? 'Card moved' : 'Card replaced'} · {dayLabel(r.created_at.slice(0, 10))} · by{' '}
                {r.staff_name}
              </Text>
            </View>
          ))}
          {rows.length > 10 ? (
            <Text style={styles.listNote}>Latest 10 shown.</Text>
          ) : null}
        </>
      ) : null}
    </Card>
  );
}

// ── Average tokens a student spends per day (calls only), for all zones or one zone ──
// Server: super_spend_per_student(from, to, zone) gives per India day: tokens, callers
// (students who made a call that day) and registered (students who existed that day; for one
// zone: students who had logged in at its kiosks by then). Averages are "per student-day":
// tokens ÷ callers and tokens ÷ registered, summed over the days of a point (or the range).

type SpendDay = { day: string; tokens: number; callers: number; registered: number };

const perStudent = (days: SpendDay[], key: 'callers' | 'registered') => {
  const n = days.reduce((s, d) => s + d[key], 0);
  return n > 0 ? days.reduce((s, d) => s + d.tokens, 0) / n : null;
};
const perDayText = (n: number | null) => (n === null ? '–' : `${tokens(Math.round(n * 10) / 10)} / day`);

function SpendPerStudent({ data, zones, allZones }: { data: Insights; zones: string[]; allZones: ZoneInfo[] }) {
  const [days, setDays] = useState<SpendDay[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    supabase
      .rpc('super_spend_per_student', { p_from: data.from_day, p_to: data.to_day, p_zones: zones.length ? zones : null })
      .then(({ data: d, error: e }) => {
        if (cancelled) return;
        setLoading(false);
        setError(e ? e.message : null);
        if (!e) setDays((d as { per_day: SpendDay[] }).per_day);
      });
    return () => {
      cancelled = true;
    };
  }, [data.from_day, data.to_day, zones]);

  const groups = !days ? [] : days.length <= 31 ? days.map((d) => ({ label: dayLabel(d.day), days: [d] })) : weeks(days);
  const points: LinePoint[] = groups.map((g) => ({
    label: g.label,
    values: [perStudent(g.days, 'callers'), perStudent(g.days, 'registered')],
  }));
  const callerDays = (days ?? []).reduce((s, d) => s + d.callers, 0);
  const latest = days && days.length ? days[days.length - 1].registered : 0;
  const zoneName = zones.length ? zoneSummary(allZones, zones) : null;

  return (
    <Card title="Average tokens spent per student, per day">
      <Text style={styles.help}>
        Calls only. "Calling students" = students who made a call that day; "All students" ={' '}
        {zones.length ? "students who have used the chosen campuses' kiosks" : 'every registered student'}. A big gap between the lines
        means many students don't call at all.
      </Text>
      {loading ? <ActivityIndicator color={colors.primary} style={{ alignSelf: 'flex-start', marginTop: 4 }} /> : null}
      <Message text={error} />
      {days ? (
        <>
          <View style={[styles.tiles, { marginTop: 10 }]}>
            <Tile label="Per calling student" value={perDayText(perStudent(days, 'callers'))} note="tokens a day, on days they call" />
            <Tile label="Per student (all)" value={perDayText(perStudent(days, 'registered'))} note="tokens a day, everyone counted" />
            <Tile
              label="Students calling"
              value={`${tokens(Math.round((callerDays / days.length) * 10) / 10)} a day`}
              note={`of ${latest} ${zoneName ? `who used ${zoneName}` : 'registered'} (${percent(callerDays / days.length, latest)})`}
            />
          </View>
          {days.length > 1 ? (
            <LineChart
              points={points}
              axis={[dayLabel(data.from_day), dayLabel(data.to_day)]}
              yFormat={(n) => tokens(Math.round(n * 10) / 10)}
              summaryTitle="Whole period"
              summary={[perStudent(days, 'callers'), perStudent(days, 'registered')]}
              series={[
                { name: 'Calling students', color: colors.primary, format: perDayText },
                { name: 'All students', color: SERIES_2, format: perDayText },
              ]}
            />
          ) : (
            <Text style={styles.empty}>Choose 7 days, 30 days or a custom range to see the trend.</Text>
          )}
        </>
      ) : null}
    </Card>
  );
}

// Round a top value up to 1 / 2 / 5 × 10ⁿ, so the gridline labels are easy numbers.
function niceMax(v: number) {
  if (v <= 0) return 10;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 5, 10].find((s) => s * p >= v) ?? 10) * p;
}

// A line chart with one shared scale and a crosshair: tap or drag to read every line at
// that point. The legend doubles as the readout (names + numbers), so a colour is never
// the only way to tell the lines apart. A null value leaves a gap (e.g. nobody called).
type Series = { name: string; color: string; format: (n: number | null) => string };
type LinePoint = { label: string; values: (number | null)[] };

function LineChart({
  points,
  series,
  axis,
  yFormat,
  summaryTitle,
  summary,
}: {
  points: LinePoint[];
  series: Series[];
  axis: [string, string];
  yFormat: (n: number) => string;
  summaryTitle: string;
  summary: (number | null)[];
}) {
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const H = 170;
  const LEFT = 44; // room for the scale labels
  const TOP = 8;
  const BOTTOM = 8;
  const plotW = Math.max(1, width - LEFT - 8);
  const plotH = H - TOP - BOTTOM;
  const max = niceMax(Math.max(0, ...points.flatMap((p) => p.values.map((v) => v ?? 0))));
  const x = (i: number) => LEFT + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (v: number) => TOP + plotH - (Math.max(0, v) / max) * plotH;
  const path = (s: number) => {
    let d = '';
    let pen = false;
    points.forEach((p, i) => {
      const v = p.values[s];
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
      pen = true;
    });
    return d.trim();
  };
  const pick = (e: GestureResponderEvent) => {
    if (points.length === 0) return;
    const lx = e.nativeEvent.locationX;
    const i = points.length === 1 ? 0 : Math.round(((lx - LEFT) / plotW) * (points.length - 1));
    setPicked(Math.max(0, Math.min(points.length - 1, i)));
  };
  const p = picked !== null && picked < points.length ? points[picked] : null;
  const shown = p ? p.values : summary;
  // Dots: on the tapped point, and on points with no neighbour (a line needs two points).
  const lonely = (s: number, i: number) =>
    points[i].values[s] !== null && (points[i - 1]?.values[s] ?? null) === null && (points[i + 1]?.values[s] ?? null) === null;

  return (
    <View>
      <Text style={styles.readoutTitle}>{p ? p.label : summaryTitle}</Text>
      <View style={styles.legend}>
        {series.map((s, k) => (
          <View key={s.name} style={{ flexDirection: 'row', alignItems: 'center', marginRight: 14 }}>
            <View style={[styles.lineSwatch, { backgroundColor: s.color }]} />
            <Text style={styles.legendText}>
              {s.name} <Text style={styles.legendValue}>{s.format(shown[k] ?? null)}</Text>
            </Text>
          </View>
        ))}
      </View>
      <View
        style={{ height: H, marginTop: 8 }}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderGrant={pick}
        onResponderMove={pick}
        onResponderTerminationRequest={() => true}>
        {width > 0 ? (
          <Svg width={width} height={H} pointerEvents="none">
            {[0, 0.5, 1].map((f) => (
              <Line key={f} x1={LEFT} x2={LEFT + plotW} y1={y(max * f)} y2={y(max * f)} stroke={f === 0 ? AXIS : GRID} strokeWidth={1} />
            ))}
            {[0, 0.5, 1].map((f) => (
              <SvgText key={`t${f}`} x={LEFT - 6} y={y(max * f) + 4} fontSize={10} fill={AXIS} textAnchor="end">
                {yFormat(max * f)}
              </SvgText>
            ))}
            {p ? <Line x1={x(picked!)} x2={x(picked!)} y1={TOP} y2={TOP + plotH} stroke={AXIS} strokeWidth={1} /> : null}
            {/* Drawn last-to-first, so the first series sits on top. */}
            {series
              .map((s, k) => (
                <Path key={s.name} d={path(k)} stroke={s.color} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
              ))
              .reverse()}
            {points.map((pt, i) =>
              series
                .map((s, k) => {
                  const v = pt.values[k];
                  if (v === null || !(i === picked || lonely(k, i))) return null;
                  return <Circle key={`${s.name}${i}`} cx={x(i)} cy={y(v)} r={5} fill={s.color} stroke={colors.card} strokeWidth={2} />;
                })
                .reverse(),
            )}
          </Svg>
        ) : null}
      </View>
      <View style={[styles.axis, { marginLeft: LEFT }]}>
        <Text style={styles.axisText}>{axis[0]}</Text>
        <Text style={styles.axisText}>{axis[1]}</Text>
      </View>
    </View>
  );
}

const KIND_LOOK: Record<Kind['kind'], { name: string; color: string }> = {
  audio: { name: 'Audio', color: colors.primary },
  video: { name: 'Video', color: SERIES_2 },
  conference: { name: 'Conference', color: SERIES_3 },
};

// One whole split into three parts: a tall segmented bar (dataviz skill: easier to read
// than a pie), the share printed on each block, then a table with the exact numbers.
function KindSplit({ kinds }: { kinds: Kind[] }) {
  const total = kinds.reduce((s, k) => s + k.tokens, 0);
  return (
    <View>
      {total > 0 ? (
        <View style={styles.segBar}>
          {kinds
            .filter((k) => k.tokens > 0)
            .map((k, i) => {
              const share = k.tokens / total;
              return (
                <View
                  key={k.kind}
                  style={[styles.seg, { flex: share, backgroundColor: KIND_LOOK[k.kind].color, marginLeft: i === 0 ? 0 : 2 }]}
                  accessibilityLabel={`${KIND_LOOK[k.kind].name}: ${tokens(k.tokens)} tokens, ${percent(k.tokens, total)}`}>
                  {share >= 0.12 ? <Text style={styles.segText}>{percent(k.tokens, total)}</Text> : null}
                </View>
              );
            })}
        </View>
      ) : (
        <Text style={styles.empty}>No tokens spent on calls in this period.</Text>
      )}
      <View style={styles.table}>
        <View style={styles.tr}>
          <Text style={[styles.th, styles.tdName]}>Kind</Text>
          <Text style={styles.th}>Calls</Text>
          <Text style={styles.th}>Talk</Text>
          <Text style={styles.th}>Tokens</Text>
          <Text style={styles.th}>Share</Text>
        </View>
        {kinds.map((k) => (
          <View key={k.kind} style={styles.tr}>
            <View style={[styles.tdName, { flexDirection: 'row', alignItems: 'center' }]}>
              <View style={[styles.swatch, { backgroundColor: KIND_LOOK[k.kind].color }]} />
              <Text style={styles.tdText}>{KIND_LOOK[k.kind].name}</Text>
            </View>
            <Text style={styles.td}>
              {k.calls}
              {k.calls > 0 ? <Text style={styles.tdSub}>{`\n${percent(k.answered, k.calls)} ans.`}</Text> : null}
            </Text>
            <Text style={styles.td}>{minutesText(k.talk_minutes)}</Text>
            <Text style={styles.td}>{tokens(k.tokens)}</Text>
            <Text style={styles.td}>{percent(k.tokens, total)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

// ───────────────────────── Kiosks ─────────────────────────

function KioskSection({ data }: { data: Insights }) {
  const ks = data.kiosks.per_kiosk;
  const now = new Date(data.now).getTime();
  const isOnline = (k: Kiosk) =>
    !!k.last_seen_at && now - new Date(k.last_seen_at).getTime() < ONLINE_MINUTES * 60 * 1000;
  const enabled = ks.filter((k) => k.is_enabled);
  const online = enabled.filter(isOnline).length;
  const calls = ks.reduce((s, k) => s + k.calls, 0);
  const answered = ks.reduce((s, k) => s + k.answered, 0);
  const talk = ks.reduce((s, k) => s + k.talk_minutes, 0);
  const callMax = Math.max(1, ...ks.map((k) => k.calls));
  const busiest = [...data.kiosks.by_hour].sort((a, b) => b.calls - a.calls)[0];

  return (
    <>
      <Text style={styles.section}>Kiosks</Text>
      <View style={styles.tiles}>
        <Tile label="Online now" value={`${online} of ${enabled.length}`} note={`Signal in the last ${ONLINE_MINUTES} min`} />
        <Tile label="Calls answered" value={percent(answered, calls)} note={`${answered} of ${plural(calls, 'call')}`} />
        <Tile
          label="Busiest hour"
          value={busiest && busiest.calls > 0 ? hourName(busiest.hour) : '–'}
          note={busiest && busiest.calls > 0 ? `${plural(busiest.calls, 'call')}, ${percent(busiest.answered, busiest.calls)} answered` : 'No calls yet'}
        />
        <Tile label="Talk time" value={minutesText(talk)} note="All kiosks, answered calls" />
      </View>

      <Card title="Calls by hour of the day">
        <Text style={styles.help}>
          Tall bars = queues may form at the kiosks. A lot of orange = parents often don't answer at that hour.
        </Text>
        <HourBars hours={data.kiosks.by_hour} />
      </Card>

      <Card title="Each kiosk">
        <Text style={styles.help}>
          Calls made from each kiosk. A kiosk with few calls may be in the wrong place or broken; one with a low answer
          rate may have a bad network.
        </Text>
        <AnsweredLegend />
        {ks.length === 0 ? <Text style={styles.empty}>No kiosks yet.</Text> : null}
        {ks.map((k) => {
          const up = isOnline(k);
          return (
            <View key={k.id} style={styles.listRow}>
              <View style={styles.listHead}>
                <Text style={styles.listName} numberOfLines={1}>
                  {k.name}
                  {k.location ? <Text style={styles.listSub}> · {k.location}</Text> : null}
                </Text>
                <Status kind={!k.is_enabled ? 'off' : up ? 'online' : 'offline'} />
              </View>
              <StackedHBar total={k.calls / callMax} part={k.calls > 0 ? k.answered / k.calls : 0} />
              <Text style={styles.listNote}>
                {plural(k.calls, 'call')}
                {k.calls > 0 ? ` · ${percent(k.answered, k.calls)} answered · ${minutesText(k.talk_minutes)} talk` : ''}
                {k.zone_login ? ` · ${k.zone_login}` : ' · no campus'}
              </Text>
            </View>
          );
        })}
      </Card>
    </>
  );
}

// ───────────────────────── Building blocks ─────────────────────────

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <View style={styles.tile}>
      <Text style={styles.tileLabel}>{label}</Text>
      <Text style={styles.tileValue}>{value}</Text>
      {note ? <Text style={styles.tileNote}>{note}</Text> : null}
    </View>
  );
}

// 24 columns, answered (blue) stacked under not answered (orange), with an easy top number.
function HourBars({ hours }: { hours: Hour[] }) {
  const [picked, setPicked] = useState<number | null>(null);
  const max = niceMax(Math.max(1, ...hours.map((h) => h.calls)));
  const p = picked !== null ? hours[picked] : null;
  return (
    <View>
      <AnsweredLegend />
      <Text style={[styles.readoutTitle, { marginTop: 6 }]}>
        {p
          ? `${hourRange(p.hour)}: ${plural(p.calls, 'call')}, ${p.answered} answered (${percent(p.answered, p.calls)})`
          : 'Tap a bar for that hour'}
      </Text>
      <View style={{ flexDirection: 'row', marginTop: 8 }}>
        <View style={styles.yAxis}>
          <Text style={styles.axisText}>{max}</Text>
          <Text style={styles.axisText}>{max / 2}</Text>
          <Text style={styles.axisText}>0</Text>
        </View>
        <View style={{ flex: 1 }}>
          <View style={[styles.gridLine, { top: 0 }]} />
          <View style={[styles.gridLine, { top: 55 }]} />
          <View style={styles.plot}>
            {hours.map((h, i) => (
              <Pressable
                key={h.hour}
                style={styles.col}
                onPress={() => setPicked(picked === i ? null : i)}
                accessibilityLabel={`${hourRange(h.hour)}: ${h.calls} calls, ${h.answered} answered`}>
                <View style={[styles.stack, { height: `${(h.calls / max) * 100}%` }, picked !== null && picked !== i && styles.dim]}>
                  {h.calls - h.answered > 0 ? (
                    <View style={[styles.bar, { flex: h.calls - h.answered, backgroundColor: SERIES_2 }]} />
                  ) : null}
                  {h.answered > 0 ? (
                    <View
                      style={[
                        styles.bar,
                        { flex: h.answered, backgroundColor: colors.primary },
                        h.calls - h.answered > 0 && styles.barLower,
                      ]}
                    />
                  ) : null}
                </View>
              </Pressable>
            ))}
          </View>
          <View style={styles.axis}>
            {[0, 6, 12, 18].map((h) => (
              <Text key={h} style={styles.axisText}>
                {hourName(h)}
              </Text>
            ))}
            <Text style={styles.axisText}>{hourName(23)}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}

function HBar({ fraction }: { fraction: number }) {
  return (
    <View style={styles.hTrack}>
      <View style={[styles.hFill, { width: `${Math.max(0, Math.min(1, fraction)) * 100}%`, backgroundColor: colors.primary }]} />
    </View>
  );
}

// Bar length = calls (vs the busiest kiosk); blue part = answered, orange = not answered.
function StackedHBar({ total, part }: { total: number; part: number }) {
  return (
    <View style={styles.hTrack}>
      <View style={{ width: `${Math.min(1, total) * 100}%`, flexDirection: 'row', height: '100%' }}>
        {part > 0 ? <View style={[styles.hFill, { flex: part, backgroundColor: colors.primary }]} /> : null}
        {part < 1 && total > 0 ? (
          <View style={[styles.hFill, { flex: 1 - part, backgroundColor: SERIES_2, marginLeft: part > 0 ? 2 : 0 }]} />
        ) : null}
      </View>
    </View>
  );
}

function AnsweredLegend() {
  return (
    <View style={styles.legend}>
      <View style={[styles.swatch, { backgroundColor: colors.primary }]} />
      <Text style={styles.legendText}>Answered</Text>
      <View style={[styles.swatch, { backgroundColor: SERIES_2, marginLeft: 14 }]} />
      <Text style={styles.legendText}>Not answered</Text>
    </View>
  );
}

function Status({ kind }: { kind: 'online' | 'offline' | 'off' }) {
  const look = {
    online: { icon: 'check-circle', text: 'Online', color: colors.success },
    offline: { icon: 'error', text: 'Offline', color: colors.danger },
    off: { icon: 'power-settings-new', text: 'Switched off', color: colors.muted },
  }[kind];
  return (
    <View style={styles.status}>
      <MaterialIcons name={look.icon as 'error'} size={15} color={look.color} />
      <Text style={[styles.statusText, { color: look.color }]}>{look.text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  rangeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 4 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 14, fontWeight: '600', color: colors.text },
  chipTextOn: { color: colors.primaryText },
  showing: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6, minHeight: 22 },
  dropdown: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
    paddingLeft: 12,
    paddingRight: 6,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  dropdownText: { flex: 1, fontSize: 14, color: colors.text },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 20 },
  sheet: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    backgroundColor: colors.card,
    borderRadius: 12,
    padding: 16,
  },
  sheetTitle: { fontSize: 17, fontWeight: '700', color: colors.text, marginBottom: 6 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 4, borderRadius: 8 },
  checkLabel: { flex: 1, fontSize: 15, color: colors.text },
  checkNote: { fontSize: 12, color: colors.danger, fontWeight: '600' },
  showingText: { fontSize: 13, color: colors.muted },
  picker: {
    marginTop: 8,
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
  },
  pickerHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  pickerMonth: { fontSize: 16, fontWeight: '700', color: colors.text },
  week: { flexDirection: 'row' },
  weekDay: { width: `${100 / 7}%`, textAlign: 'center', fontSize: 12, color: colors.muted, paddingVertical: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: `${100 / 7}%`, height: 40, alignItems: 'center', justifyContent: 'center' },
  cellInside: { backgroundColor: '#e3ebff' },
  cellEdge: { backgroundColor: colors.primary, borderRadius: 8 },
  cellText: { fontSize: 15, color: colors.text },
  cellTextEdge: { color: colors.primaryText, fontWeight: '700' },
  cellFuture: { color: colors.border },
  pickerNote: { fontSize: 13, color: colors.muted, marginTop: 8 },
  pickerButtons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 10 },
  section: { fontSize: 20, fontWeight: '700', color: colors.text, marginTop: 18, marginBottom: 8 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 4 },
  tile: {
    flexGrow: 1,
    flexBasis: '45%',
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
  },
  tileLabel: { fontSize: 13, color: colors.muted, fontWeight: '600' },
  tileValue: { fontSize: 24, fontWeight: '700', color: colors.text, marginTop: 4, fontVariant: ['tabular-nums'] },
  tileNote: { fontSize: 12, color: colors.muted, marginTop: 2 },
  help: { fontSize: 13, color: colors.muted, marginBottom: 4 },
  empty: { fontSize: 14, color: colors.muted, marginTop: 8 },
  readoutTitle: { fontSize: 13, fontWeight: '600', color: colors.text, marginTop: 8, fontVariant: ['tabular-nums'] },
  legend: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', rowGap: 4, marginTop: 6 },
  legendText: { fontSize: 12, color: colors.text },
  legendValue: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  lineSwatch: { width: 14, height: 3, borderRadius: 2, marginRight: 5 },
  swatch: { width: 12, height: 12, borderRadius: 3, marginRight: 5 },
  plot: {
    height: 110,
    flexDirection: 'row',
    alignItems: 'flex-end',
    borderBottomWidth: 1,
    borderBottomColor: AXIS,
  },
  yAxis: { width: 26, height: 110, justifyContent: 'space-between', alignItems: 'flex-end', paddingRight: 4, marginTop: -6 },
  gridLine: { position: 'absolute', left: 0, right: 0, height: 1, backgroundColor: GRID },
  col: { flex: 1, height: '100%', justifyContent: 'flex-end', paddingHorizontal: 1 },
  stack: { justifyContent: 'flex-end' },
  bar: { borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  barLower: { borderTopLeftRadius: 0, borderTopRightRadius: 0, marginTop: 2 },
  dim: { opacity: 0.35 },
  axis: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
  axisText: { fontSize: 11, color: AXIS },
  segBar: { flexDirection: 'row', height: 44, marginTop: 10, borderRadius: 4, overflow: 'hidden' },
  seg: { alignItems: 'center', justifyContent: 'center' },
  segText: { color: '#ffffff', fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  table: { marginTop: 12 },
  tr: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: GRID,
  },
  th: { flex: 1, fontSize: 12, fontWeight: '700', color: colors.muted, textAlign: 'right' },
  td: { flex: 1, fontSize: 14, color: colors.text, textAlign: 'right', fontVariant: ['tabular-nums'] },
  tdSub: { fontSize: 11, color: colors.muted },
  tdName: { flex: 1.4, textAlign: 'left' },
  tdText: { fontSize: 14, color: colors.text, fontWeight: '600' },
  listRow: { marginTop: 14 },
  listHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  listName: { fontSize: 15, fontWeight: '600', color: colors.text, flexShrink: 1 },
  listSub: { fontWeight: '400', color: colors.muted },
  listValue: { fontSize: 15, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
  listNote: { fontSize: 12, color: colors.muted, marginTop: 4 },
  hTrack: { height: 10, marginTop: 6, borderRadius: 4, backgroundColor: '#eef1f5', overflow: 'hidden' },
  hFill: { height: '100%', borderRadius: 4 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  statusText: { fontSize: 12, fontWeight: '700' },
});
