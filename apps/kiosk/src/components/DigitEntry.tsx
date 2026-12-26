// Numbers with the Pi's buttons only: UP / DOWN change the digit, OK takes it, BACK removes one.
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { type PanelKey } from '@/lib/panel';
import { colors } from '@/lib/theme';

const DONE = 10; // the ✓ choice, offered once enough digits are in

export function DigitEntry({
  length,
  minLength = length,
  secret,
  busy,
  onDone,
  onBackWhenEmpty,
  useKeys,
}: {
  length: number; // the most digits; reaching it finishes by itself
  minLength?: number;
  secret?: boolean;
  busy?: boolean;
  onDone: (value: string) => void;
  onBackWhenEmpty?: () => void;
  useKeys: (handle: (key: PanelKey) => void) => void;
}) {
  const [value, setValue] = useState('');
  const [digit, setDigit] = useState(0);
  const full = value.length >= length;
  const choices = value.length >= minLength && minLength < length ? DONE + 1 : DONE;

  useKeys((key) => {
    if (busy) return;
    if (key === 'up') setDigit((d) => (d + 1) % choices);
    else if (key === 'down') setDigit((d) => (d + choices - 1) % choices);
    else if (key === 'back') {
      if (!value) return onBackWhenEmpty?.();
      setValue(value.slice(0, -1));
      setDigit(0);
    } else if (key === 'ok') {
      if (digit === DONE) return finish(value);
      if (full) return finish(value); // a refused code: OK sends it again
      const next = value + digit;
      setValue(next);
      setDigit(0);
      if (next.length >= length) finish(next);
    }
  });

  function finish(v: string) {
    onDone(v);
  }

  const shown = secret ? '●'.repeat(value.length) : value;
  return (
    <View style={styles.box}>
      <Text style={styles.value}>{shown || ' '}</Text>
      {full ? null : <Text style={styles.digit}>▲ {digit === DONE ? '✓' : digit} ▼</Text>}
      <Text style={styles.help}>{busy ? 'Please wait…' : 'UP / DOWN choose · OK next · BACK delete'}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', gap: 10, marginVertical: 8 },
  value: { fontSize: 36, fontWeight: '800', letterSpacing: 6, color: colors.text, minHeight: 46 },
  digit: {
    fontSize: 48,
    fontWeight: '800',
    color: colors.text,
    paddingHorizontal: 24,
    borderWidth: 6,
    borderColor: '#ff8a00',
    borderRadius: 14,
  },
  help: { fontSize: 15, color: colors.muted, textAlign: 'center' },
});
