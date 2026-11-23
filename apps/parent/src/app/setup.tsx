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
import {
  OPTIONAL_STEPS,
  batteryHint,
  confirmStep,
  doStep,
  isStepDone,
  leaveLockScreen,
  markSetupSeen,
  onTestAnswered,
  startTestCall,
  stepsNeeded,
  type StepId,
} from '@/lib/setup';
import { colors, radius } from '@/lib/theme';

type Page = StepId | 'test';
type Icon = keyof typeof MaterialIcons.glyphMap;

const TEXT: Record<StepId, { icon: Icon; title: string; body: string; button: string }> = {
  notifications: {
    icon: 'notifications-active',
    title: 'Allow notifications',
    body: 'So your phone rings when your child calls, and you see missed calls and low-balance alerts.',
    button: 'Allow notifications',
  },
  camera: {
    icon: 'videocam',
    title: 'Allow camera and microphone',
    body: 'So your child can see and hear you in calls. Hello Bheta only uses them during a call.',
    button: 'Allow camera and microphone',
  },
  bluetooth: {
    icon: 'bluetooth',
    title: 'Bluetooth earphones (optional)',
    body: 'Allow "Nearby devices" if you want to talk using Bluetooth earphones. You can skip this.',
    button: 'Allow',
  },
  battery: {
    icon: 'battery-charging-full',
    title: 'Let calls ring on time',
    body: 'Your phone stops apps in the background to save battery, so calls can ring late or not at all.',
    button: 'Open settings',
  },
  lockscreen: {
    icon: 'screen-lock-portrait',
    title: 'Show calls on the lock screen',
    body:
      'Your phone hides calls behind the lock screen. Tap the button, then tap "Other permissions" and switch on ' +
      '"Show on Lock screen" and "Open new windows while running in the background" (choose "Always allow" for each).',
    button: 'Open settings',
  },
  fullscreen: {
    icon: 'phone-in-talk',
    title: 'Ring on the lock screen',
    body: 'So the call screen opens even when your phone is locked. Switch on "Allow full screen notifications" for Hello Bheta.',
    button: 'Open setting',
  },
};

// Steps Android can't check: after the settings page, the parent taps "I've done it".
const CONFIRM_STEPS: StepId[] = ['battery', 'lockscreen'];

const WAIT_FOR_RING_MS = 75 * 1000; // 8 s server wait + ringing time, with some room

export default function SetupScreen() {
  // only=test: just the test call. tested=1: the test call was answered while this screen was closed.
  const { only, tested } = useLocalSearchParams<{ only?: string; tested?: string }>();
  const [pages, setPages] = useState<Page[] | null>(null);
  const [index, setIndex] = useState(0);
  const [stillOff, setStillOff] = useState(false);
  const [busy, setBusy] = useState(false);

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
      await doStep(id);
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
            {only === 'test' ? 'Test call' : `Get ready for calls · Step ${index + 1} of ${stepCount}`}
          </Text>
          <Pressable onPress={finish} hitSlop={12}>
            <Text style={styles.later}>{only === 'test' ? 'Close' : 'Do this later'}</Text>
          </Pressable>
        </View>

        {page === 'test' ? (
          <TestCallPage onFinish={finish} answered={tested === '1'} />
        ) : (
          <View style={styles.card}>
            <View style={styles.iconCircle}>
              <MaterialIcons name={TEXT[page].icon} size={56} color={colors.primary} />
            </View>
            <Text style={styles.title}>{TEXT[page].title}</Text>
            <Text style={styles.text}>{TEXT[page].body}</Text>
            {page === 'battery' ? <Text style={styles.hint}>{batteryHint()}</Text> : null}
            {stillOff ? (
              <Text style={styles.hint}>
                {CONFIRM_STEPS.includes(page)
                  ? 'Done it? Tap "I\'ve done it". Otherwise tap the button again.'
                  : 'It is still switched off. Tap the button again and choose "Allow".'}
              </Text>
            ) : null}
            <View style={styles.buttons}>
              <Button title={TEXT[page].button} onPress={() => pressStep(page)} busy={busy} />
              {CONFIRM_STEPS.includes(page) && stillOff ? (
                <Button
                  title="I've done it"
                  variant="secondary"
                  onPress={async () => {
                    await confirmStep(page);
                    next(page);
                  }}
                />
              ) : null}
              <Button
                title={OPTIONAL_STEPS.includes(page) ? 'Skip' : 'Skip for now'}
                variant="link"
                onPress={() => next(page)}
              />
            </View>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

// The last page: the server rings this phone like a real call.
function TestCallPage({ onFinish, answered }: { onFinish: () => void; answered: boolean }) {
  const [state, setState] = useState<'ready' | 'waiting' | 'done' | 'failed'>(answered ? 'done' : 'ready');
  const [error, setError] = useState<string | null>(null);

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
        <Text style={styles.title}>All set!</Text>
        <Text style={styles.text}>Calls from your child will ring on this phone.</Text>
        <View style={styles.buttons}>
          <Button title="Done" onPress={onFinish} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.card}>
      <View style={styles.iconCircle}>
        <MaterialIcons name="ring-volume" size={56} color={colors.primary} />
      </View>
      <Text style={styles.title}>Try a test call</Text>

      {state === 'ready' ? (
        <>
          <Text style={styles.text}>
            We will ring your phone like a call from your child, so you know calls will reach you.
          </Text>
          <Message text={error} />
          <View style={styles.buttons}>
            <Button title="Ring my phone" onPress={ring} />
            <Button title="Skip the test" variant="link" onPress={onFinish} />
          </View>
        </>
      ) : null}

      {state === 'waiting' ? (
        <>
          <Text style={styles.bigStep}>1. Lock your phone now (press the power button).</Text>
          <Text style={styles.bigStep}>2. In about 10 seconds it will ring: "Hello Bheta test call".</Text>
          <Text style={styles.bigStep}>3. Tap Answer.</Text>
        </>
      ) : null}

      {state === 'failed' ? (
        <>
          <Text style={styles.text}>Didn&apos;t ring? Please check:</Text>
          <Text style={styles.bullet}>• The internet is on (Wi-Fi or mobile data).</Text>
          <Text style={styles.bullet}>• The phone is not on silent or "Do not disturb".</Text>
          <Text style={styles.bullet}>• You did the earlier steps (tap "Close" and open this again from the home screen).</Text>
          <Message text={error} />
          <View style={styles.buttons}>
            <Button title="Try again" onPress={ring} />
            <Button title="Finish anyway" variant="link" onPress={onFinish} />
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
});
