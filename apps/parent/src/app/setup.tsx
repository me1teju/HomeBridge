// "Get ready for calls": one step per screen, big buttons, plain words.
// Shown once after login (see _layout.tsx), and from the home screen card
// ("Calls may not ring", or "Test call" with ?only=test).
// Steps this phone has already done are skipped. The last step is a test call
// that rings through the server exactly like a real call.
import { MaterialIcons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Message } from '@/components/ui';
import { useT } from '@/lib/language';
import {
  PERMISSIONS,
  batteryHint,
  confirmStep,
  fullScreenHint,
  doStep,
  isStepDone,
  leaveLockScreen,
  markSetupSeen,
  onTestAnswered,
  startTestCall,
  stepsNeeded,
  type PermissionId,
  type StepId,
} from '@/lib/setup';
import { STRINGS, type StringKey } from '@/lib/strings';
import { colors, radius } from '@/lib/theme';

type Page = StepId | 'test';
type Icon = keyof typeof MaterialIcons.glyphMap;

// The text of each page is in strings.ts (setup.*), in every language.
const TEXT: Record<StepId, { icon: Icon; title: StringKey; body: StringKey; button: StringKey }> = {
  permissions: { icon: 'verified-user', title: 'setup.permTitle', body: 'setup.permText', button: 'setup.permButton' },
  battery: { icon: 'battery-charging-full', title: 'setup.batteryTitle', body: 'setup.batteryText', button: 'setup.openSettings' },
  autostart: { icon: 'restart-alt', title: 'setup.autostartTitle', body: 'setup.autostartText', button: 'setup.openSettings' },
  lockscreen: { icon: 'screen-lock-portrait', title: 'setup.lockTitle', body: 'setup.lockText', button: 'setup.openSettings' },
  fullscreen: { icon: 'phone-in-talk', title: 'setup.fullTitle', body: 'setup.fullText', button: 'setup.openSettings' },
};

// The rows on the "permissions" page (ticked once allowed).
const PERMISSION_ROWS: Record<PermissionId, { icon: Icon; title: StringKey; why: StringKey }> = {
  notifications: { icon: 'notifications-active', title: 'setup.permNotif', why: 'setup.permNotifWhy' },
  camera: { icon: 'videocam', title: 'setup.permCamera', why: 'setup.permCameraWhy' },
  bluetooth: { icon: 'bluetooth', title: 'setup.permBluetooth', why: 'setup.permBluetoothWhy' },
};

// Steps Android can't check: after the settings page, the parent taps "I've done it".
const CONFIRM_STEPS: StepId[] = ['battery', 'autostart', 'lockscreen'];

const WAIT_FOR_RING_MS = 75 * 1000; // 8 s server wait + ringing time, with some room

export default function SetupScreen() {
  // only=test: just the test call. tested=1: the test call was answered while this screen was closed.
  const { only, tested } = useLocalSearchParams<{ only?: string; tested?: string }>();
  const [pages, setPages] = useState<Page[] | null>(null);
  const [index, setIndex] = useState(0);
  const [stillOff, setStillOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const t = useT();

  // Which pages this phone needs (worked out once, so "Step 2 of 4" stays put).
  useEffect(() => {
    (async () => {
      const needed = only === 'test' ? [] : await stepsNeeded();
      setPages([...needed, 'test']);
    })();
  }, [only]);

  const page = pages?.[index] ?? null;

  // Move on from page `from`, but only if we're still on it. Coming back from a
  // pop-up or settings page, both pressStep and the AppState listener below call
  // this; without the check the screen jumped two steps and skipped one.
  const pagesRef = useRef<Page[] | null>(null);
  pagesRef.current = pages;
  const next = useCallback((from: Page) => {
    setStillOff(false);
    setIndex((i) => (pagesRef.current?.[i] === from ? i + 1 : i));
  }, []);

  // Coming back from Android's settings: if the step is done now, move on by itself.
  const pageRef = useRef<Page | null>(null);
  pageRef.current = page;
  useEffect(() => {
    const sub = AppState.addEventListener('change', async (state) => {
      const p = pageRef.current;
      if (state !== 'active' || !p || p === 'test') return;
      if (await isStepDone(p)) next(p);
    });
    return () => sub.remove();
  }, [next]);

  async function pressStep(id: StepId) {
    setBusy(true);
    try {
      await doStep(id, stillOff);
    } catch {}
    setBusy(false);
    if (await isStepDone(id)) next(id);
    else setStillOff(true); // a settings page opened: AppState above moves on when they come back
  }

  async function finish() {
    await markSetupSeen();
    leaveLockScreen();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  if (!pages || !page) {
    return <SafeAreaView style={styles.screen} />;
  }

  const stepCount = pages.length;
  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.topRow}>
          <Text style={styles.progress}>
            {only === 'test' ? t('setup.testOnly') : t('setup.progress', { n: index + 1, total: stepCount })}
          </Text>
          <Pressable onPress={finish} hitSlop={12}>
            <Text style={styles.later}>{t(only === 'test' ? 'setup.close' : 'setup.later')}</Text>
          </Pressable>
        </View>

        {page === 'test' ? (
          <TestCallPage onFinish={finish} answered={tested === '1'} />
        ) : (
          <View style={styles.card}>
            <View style={styles.iconCircle}>
              <MaterialIcons name={TEXT[page].icon} size={56} color={colors.primary} />
            </View>
            <Text style={styles.title}>{t(TEXT[page].title)}</Text>
            <Text style={styles.text}>{t(page === 'fullscreen' ? fullScreenHint() : TEXT[page].body)}</Text>
            {page === 'permissions' ? <PermissionList /> : null}
            {page === 'battery' ? <Text style={styles.hint}>{t(batteryHint())}</Text> : null}
            {stillOff ? (
              <Text style={styles.hint}>
                {t(
                  CONFIRM_STEPS.includes(page)
                    ? 'setup.confirmHint'
                    : page === 'permissions'
                      ? 'setup.permStillOff'
                      : 'setup.stillOff',
                )}
              </Text>
            ) : null}
            <View style={styles.buttons}>
              <Button title={t(TEXT[page].button)} onPress={() => pressStep(page)} busy={busy} />
              {CONFIRM_STEPS.includes(page) && stillOff ? (
                <Button
                  title={t('setup.doneIt')}
                  variant="secondary"
                  onPress={async () => {
                    await confirmStep(page);
                    next(page);
                  }}
                />
              ) : null}
              <Button title={t('setup.skip')} variant="link" onPress={() => next(page)} />
            </View>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

// The "permissions" page's list: what the pop-ups are for. Just information:
// no tick circles (owner, 2026-12-07: parents tried to tap them). The Allow button does it all.
function PermissionList() {
  const t = useT();
  return (
    <View style={styles.list}>
      {PERMISSIONS.map((id) => (
        <View key={id} style={styles.row}>
          <MaterialIcons name={PERMISSION_ROWS[id].icon} size={28} color={colors.primary} />
          <View style={{ flex: 1 }}>
            <Text style={styles.rowTitle}>{t(PERMISSION_ROWS[id].title)}</Text>
            <Text style={styles.rowWhy}>{t(PERMISSION_ROWS[id].why)}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

// The last page: the server rings this phone like a real call.
function TestCallPage({ onFinish, answered }: { onFinish: () => void; answered: boolean }) {
  const [state, setState] = useState<'ready' | 'waiting' | 'done' | 'failed'>(answered ? 'done' : 'ready');
  const [error, setError] = useState<string | null>(null);
  const t = useT();
  // Our own errors are strings.ts keys; the server's messages are shown as they are.
  const errorText = error && error in STRINGS.en ? t(error as StringKey) : error;

  // Answer on the ringing screen → "All set!"
  useEffect(() => {
    onTestAnswered(() => setState('done'));
    return () => onTestAnswered(null);
  }, []);

  // No answer in time → "Didn't ring?"
  useEffect(() => {
    if (state !== 'waiting') return;
    const t = setTimeout(() => setState('failed'), WAIT_FOR_RING_MS);
    return () => clearTimeout(t);
  }, [state]);

  async function ring() {
    setError(null);
    const err = await startTestCall();
    if (err) return setError(err);
    setState('waiting');
  }

  if (state === 'done') {
    return (
      <View style={styles.card}>
        <View style={[styles.iconCircle, { backgroundColor: '#e6f6ed' }]}>
          <MaterialIcons name="check-circle" size={64} color={colors.success} />
        </View>
        <Text style={styles.title}>{t('setup.allSet')}</Text>
        <Text style={styles.text}>{t('setup.allSetText')}</Text>
        <View style={styles.buttons}>
          <Button title={t('setup.done')} onPress={onFinish} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.card}>
      <View style={styles.iconCircle}>
        <MaterialIcons name="ring-volume" size={56} color={colors.primary} />
      </View>
      <Text style={styles.title}>{t('setup.testTitle')}</Text>

      {state === 'ready' ? (
        <>
          <Text style={styles.text}>{t('setup.testText')}</Text>
          <Message text={errorText} />
          <View style={styles.buttons}>
            <Button title={t('setup.ring')} onPress={ring} />
            <Button title={t('setup.skipTest')} variant="link" onPress={onFinish} />
          </View>
        </>
      ) : null}

      {state === 'waiting' ? (
        <>
          <Text style={styles.bigStep}>{t('setup.step1')}</Text>
          <Text style={styles.bigStep}>{t('setup.step2')}</Text>
          <Text style={styles.bigStep}>{t('setup.step3')}</Text>
        </>
      ) : null}

      {state === 'failed' ? (
        <>
          <Text style={styles.text}>{t('setup.noRing')}</Text>
          <Text style={styles.bullet}>• {t('setup.check1')}</Text>
          <Text style={styles.bullet}>• {t('setup.check2')}</Text>
          <Text style={styles.bullet}>• {t('setup.check3')}</Text>
          <Message text={errorText} />
          <View style={styles.buttons}>
            <Button title={t('setup.tryAgain')} onPress={ring} />
            <Button title={t('setup.finishAnyway')} variant="link" onPress={onFinish} />
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  body: { padding: 20, gap: 16, maxWidth: 520, width: '100%', alignSelf: 'center' },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  progress: { flex: 1, fontSize: 14, fontWeight: '700', color: colors.muted },
  later: { fontSize: 15, fontWeight: '700', color: colors.primary },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius,
    padding: 24,
    alignItems: 'center',
    gap: 12,
  },
  iconCircle: {
    width: 104,
    height: 104,
    borderRadius: 52,
    backgroundColor: '#e8eefc',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  title: { fontSize: 24, fontWeight: '800', color: colors.text, textAlign: 'center' },
  text: { fontSize: 17, color: colors.text, textAlign: 'center', lineHeight: 24 },
  hint: { fontSize: 16, color: colors.primary, fontWeight: '700', textAlign: 'center', lineHeight: 22 },
  bigStep: { fontSize: 18, color: colors.text, fontWeight: '700', alignSelf: 'stretch', lineHeight: 26 },
  bullet: { fontSize: 16, color: colors.text, alignSelf: 'stretch', lineHeight: 23 },
  buttons: { alignSelf: 'stretch', gap: 10, marginTop: 8 },
  list: { alignSelf: 'stretch', gap: 4, marginTop: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10 },
  rowTitle: { fontSize: 17, fontWeight: '700', color: colors.text },
  rowWhy: { fontSize: 14, color: colors.muted, marginTop: 2, lineHeight: 19 },
});
