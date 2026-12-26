// "Call settings" (owner, 2026-12-07): everything calls need on this phone, each
// marked On or Off, with a "Turn on" button for what is off (e.g. a parent who
// said "Don't allow" the first time). Opened from the status row at the top of home.
// Checked again whenever the parent comes back from Android's settings.
// The list and the "Turn on" actions are in lib/setup.native.ts (callChecks, turnOn).
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AppState, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button } from '@/components/ui';
import { useT } from '@/lib/language';
import { batteryHint, callChecks, confirmStep, fullScreenHint, turnOn, type Check, type CheckId } from '@/lib/setup';
import type { StringKey } from '@/lib/strings';
import { colors, radius } from '@/lib/theme';

type Icon = keyof typeof MaterialIcons.glyphMap;

const ROWS: Record<CheckId, { icon: Icon; title: StringKey; text: StringKey | 'batteryHint' | 'fullScreenHint' }> = {
  notifications: { icon: 'notifications-active', title: 'setup.permNotif', text: 'setup.permNotifWhy' },
  camera: { icon: 'videocam', title: 'setup.permCamera', text: 'setup.permCameraWhy' },
  bluetooth: { icon: 'bluetooth', title: 'setup.permBluetooth', text: 'setup.permBluetoothWhy' },
  battery: { icon: 'battery-charging-full', title: 'setup.batteryTitle', text: 'batteryHint' },
  autostart: { icon: 'restart-alt', title: 'setup.autostartTitle', text: 'setup.autostartText' },
  lockscreen: { icon: 'screen-lock-portrait', title: 'setup.lockTitle', text: 'setup.lockText' },
  fullscreen: { icon: 'phone-in-talk', title: 'setup.fullTitle', text: 'fullScreenHint' },
};

// Rows whose text is an instruction ("Tap the button, then …"): shown only while
// the row is Off. Once it is On the instruction made no sense (pitch test P8).
const INSTRUCTION: CheckId[] = ['battery', 'autostart', 'lockscreen', 'fullscreen'];

// Bluetooth earphones are optional: "Off" is shown in grey, not red.
const OPTIONAL: CheckId[] = ['bluetooth'];
// Android can't tell us these, so after the settings page the parent taps "I've done it".
const CONFIRM: CheckId[] = ['battery', 'autostart', 'lockscreen'];

export default function CallSettingsScreen() {
  const t = useT();
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [busy, setBusy] = useState<CheckId | null>(null);
  const [opened, setOpened] = useState<CheckId[]>([]); // settings pages opened (for "I've done it")

  const load = useCallback(() => {
    callChecks().then(setChecks, () => setChecks([]));
  }, []);
  useFocusEffect(load);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') load();
    });
    return () => sub.remove();
  }, [load]);

  async function press(id: CheckId) {
    setBusy(id);
    try {
      await turnOn(id);
    } catch {}
    setBusy(null);
    if (CONFIRM.includes(id)) setOpened((o) => (o.includes(id) ? o : [...o, id]));
    load();
  }

  if (!checks) return <View style={styles.screen} />;
  const allOn = checks.every((c) => c.on || OPTIONAL.includes(c.id));

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.intro}>{t('cs.intro')}</Text>
      <View style={[styles.summary, allOn ? styles.summaryOk : styles.summaryBad]}>
        <MaterialIcons
          name={allOn ? 'check-circle' : 'warning'}
          size={24}
          color={allOn ? colors.success : colors.danger}
        />
        <Text style={styles.summaryText}>{t(allOn ? 'cs.allOn' : 'cs.someOff')}</Text>
      </View>

      {checks.map(({ id, on }) => {
        const row = ROWS[id];
        const optional = OPTIONAL.includes(id);
        return (
          <View key={id} style={styles.card}>
            <View style={styles.rowTop}>
              <MaterialIcons name={row.icon} size={28} color={colors.primary} />
              <Text style={styles.rowTitle}>{t(row.title)}</Text>
              <View style={[styles.pill, on ? styles.pillOn : optional ? styles.pillGrey : styles.pillOff]}>
                <Text style={[styles.pillText, { color: on ? colors.success : optional ? colors.muted : colors.danger }]}>
                  {t(on ? 'cs.on' : 'cs.off')}
                </Text>
              </View>
            </View>
            {on && INSTRUCTION.includes(id) ? null : (
              <Text style={styles.rowText}>
                {t(row.text === 'batteryHint' ? batteryHint() : row.text === 'fullScreenHint' ? fullScreenHint() : row.text)}
              </Text>
            )}
            {!on ? (
              <View style={styles.buttons}>
                <Button title={t('cs.turnOn')} onPress={() => press(id)} busy={busy === id} />
                {CONFIRM.includes(id) && opened.includes(id) ? (
                  <Button
                    title={t('setup.doneIt')}
                    variant="secondary"
                    onPress={async () => {
                      await confirmStep(id as 'battery' | 'autostart' | 'lockscreen');
                      load();
                    }}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}

      <View style={styles.card}>
        <Text style={styles.rowText}>{t('cs.testHint')}</Text>
        <View style={styles.buttons}>
          <Button
            title={t('home.testCall')}
            variant="secondary"
            onPress={() => router.push({ pathname: '/setup', params: { only: 'test' } })}
          />
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, gap: 12, maxWidth: 560, width: '100%', alignSelf: 'center' },
  intro: { fontSize: 16, color: colors.text, lineHeight: 23 },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: radius, padding: 14, borderWidth: 1 },
  summaryOk: { backgroundColor: '#e6f6ed', borderColor: '#b7e4c7' },
  summaryBad: { backgroundColor: '#fff8e6', borderColor: '#f3d48a' },
  summaryText: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.text, lineHeight: 22 },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    gap: 8,
  },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowTitle: { flex: 1, fontSize: 17, fontWeight: '800', color: colors.text },
  rowText: { fontSize: 15, color: colors.muted, lineHeight: 21 },
  pill: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 4 },
  pillOn: { backgroundColor: '#e6f6ed' },
  pillOff: { backgroundColor: '#fdecec' },
  pillGrey: { backgroundColor: '#eef1f5' },
  pillText: { fontSize: 14, fontWeight: '800' },
  buttons: { gap: 8, marginTop: 4 },
});
