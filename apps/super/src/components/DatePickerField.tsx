import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '@/lib/theme';

// A date box that opens a month calendar (owner 2026-12-07: pick dates instead of typing them).
// Plain JS, no phone code, so it works on every installed build. The value stays the text
// "DD-MM-YYYY" that the screens already use. Days after `max` (default: today) can't be picked.
// Same file in the Campus (admin) and Super apps.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

// "25-12-2026" → Date (midnight), or null.
export function dayFromText(text: string): Date | null {
  const m = text.trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (!m) return null;
  const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return d.getDate() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 ? d : null;
}

export function dayToText(d: Date) {
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export function DatePickerField({
  label,
  value,
  onChange,
  max,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  max?: Date;
}) {
  const picked = dayFromText(value);
  const last = max ?? new Date();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => {
    const d = picked ?? new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });

  function show() {
    const d = picked ?? new Date();
    setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
    setOpen(true);
  }

  // The grid: blanks before the 1st (weeks start on Monday), then the days.
  const firstWeekday = (month.getDay() + 6) % 7;
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: (Date | null)[] = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i + 1)),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  const canNext = new Date(month.getFullYear(), month.getMonth() + 1, 1) <= last;
  const today = new Date();

  return (
    <View style={{ flex: 1 }}>
      <Text style={styles.label}>{label}</Text>
      <Pressable onPress={show} style={({ pressed }) => [styles.box, pressed && { opacity: 0.7 }]} accessibilityRole="button">
        <Text style={styles.boxText}>
          {picked ? `${picked.getDate()} ${SHORT[picked.getMonth()]} ${picked.getFullYear()}` : 'Choose a date'}
        </Text>
        <MaterialIcons name="event" size={20} color={colors.primary} />
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          {/* Taps inside the calendar must not close it */}
          <Pressable style={styles.sheet} onPress={() => {}}>
            <View style={styles.head}>
              <Pressable
                hitSlop={10}
                onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
                accessibilityLabel="Previous month">
                <MaterialIcons name="chevron-left" size={32} color={colors.primary} />
              </Pressable>
              <Text style={styles.title}>
                {MONTHS[month.getMonth()]} {month.getFullYear()}
              </Text>
              <Pressable
                hitSlop={10}
                disabled={!canNext}
                onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
                accessibilityLabel="Next month">
                <MaterialIcons name="chevron-right" size={32} color={canNext ? colors.primary : colors.border} />
              </Pressable>
            </View>
            <View style={styles.row}>
              {WEEKDAYS.map((w) => (
                <Text key={w} style={styles.weekday}>
                  {w}
                </Text>
              ))}
            </View>
            {Array.from({ length: cells.length / 7 }, (_, r) => (
              <View key={r} style={styles.row}>
                {cells.slice(r * 7, r * 7 + 7).map((d, i) => {
                  if (!d) return <View key={i} style={styles.cell} />;
                  const off = d > last;
                  const on = picked !== null && sameDay(d, picked);
                  return (
                    <Pressable
                      key={i}
                      disabled={off}
                      onPress={() => {
                        onChange(dayToText(d));
                        setOpen(false);
                      }}
                      style={[styles.cell, on && styles.cellOn, sameDay(d, today) && !on && styles.cellToday]}>
                      <Text style={[styles.day, off && styles.dayOff, on && styles.dayOn]}>{d.getDate()}</Text>
                    </Pressable>
                  );
                })}
              </View>
            ))}
            <View style={styles.foot}>
              <Pressable
                hitSlop={8}
                onPress={() => {
                  onChange(dayToText(today));
                  setOpen(false);
                }}>
                <Text style={styles.link}>Today</Text>
              </Pressable>
              <Pressable hitSlop={8} onPress={() => setOpen(false)}>
                <Text style={styles.link}>Cancel</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 13, fontWeight: '600', color: colors.muted, marginBottom: 4 },
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: colors.card,
  },
  boxText: { fontSize: 16, color: colors.text },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 20 },
  sheet: { backgroundColor: colors.card, borderRadius: radius, padding: 16, width: '100%', maxWidth: 420, alignSelf: 'center' },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  title: { fontSize: 18, fontWeight: '700', color: colors.text },
  row: { flexDirection: 'row' },
  weekday: { flex: 1, textAlign: 'center', fontSize: 12, fontWeight: '700', color: colors.muted, paddingVertical: 6 },
  cell: { flex: 1, aspectRatio: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 999, margin: 1 },
  cellOn: { backgroundColor: colors.primary },
  cellToday: { borderWidth: 1, borderColor: colors.primary },
  day: { fontSize: 16, color: colors.text },
  dayOff: { color: colors.border },
  dayOn: { color: colors.primaryText, fontWeight: '700' },
  foot: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10, paddingHorizontal: 4 },
  link: { fontSize: 16, fontWeight: '700', color: colors.primary },
});
