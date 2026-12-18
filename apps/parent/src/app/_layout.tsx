import '@/lib/livekit-setup'; // phones: switch on the calling engine first
import { router, Stack, usePathname } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { ActivityIndicator, View } from 'react-native';
import { AlertBanner } from '@/components/AlertBanner';
import { AuthProvider, useAuth } from '@/lib/auth';
import { LanguageProvider, useLanguage, useT } from '@/lib/language';
import {
  isCallScreenOpen,
  isTestCall,
  leaveLockScreen,
  registerForPush,
  setCallScreenOpen,
  setupCalls,
  takeAnsweredCall,
  whenAlertTapped,
  whenAnswered,
} from '@/lib/incoming';
import { SETUP_SUPPORTED, setupSeen, testAnswered } from '@/lib/setup';
import { colors } from '@/lib/theme';

function Screens() {
  const { ready, home, needsProfile } = useAuth();
  const loggedIn = home !== null;
  const { chosen: languageChosen } = useLanguage();
  const t = useT();

  // A call answered on the ring screen, waiting for the call screen to open.
  const [answeredCall, setAnsweredCall] = useState<string | null>(null);
  // A missed-call alert was tapped: open the Notifications screen.
  const [openNotices, setOpenNotices] = useState(false);
  // First login on this phone: open "Get ready for calls" once.
  const [openSetup, setOpenSetup] = useState(false);

  // Logged in: get ready to ring, save this phone's push address, and listen
  // for "Answer" (also one tapped while the app was still closed).
  useEffect(() => {
    if (!loggedIn) return;
    whenAnswered((callId) => setAnsweredCall(callId));
    (async () => {
      await setupCalls();
      const waiting = await takeAnsweredCall();
      if (waiting) setAnsweredCall(waiting);
      await registerForPush();
      await whenAlertTapped(() => setOpenNotices(true));
      if (SETUP_SUPPORTED && !waiting && !(await setupSeen())) setOpenSetup(true);
    })();
  }, [loggedIn]);

  useEffect(() => {
    if (!ready || !loggedIn || !openSetup) return;
    const t = setTimeout(() => {
      router.push('/setup');
      setOpenSetup(false);
    }, 50);
    return () => clearTimeout(t);
  }, [ready, loggedIn, openSetup]);

  // First time the app is opened on this phone: let the parent pick a language.
  useEffect(() => {
    if (!ready || loggedIn || languageChosen !== false) return;
    const t = setTimeout(() => router.push({ pathname: '/language', params: { first: '1' } }), 50);
    return () => clearTimeout(t);
  }, [ready, loggedIn, languageChosen]);

  useEffect(() => {
    if (!ready || !loggedIn || !openNotices) return;
    const t = setTimeout(() => {
      router.push('/notifications');
      setOpenNotices(false);
    }, 50);
    return () => clearTimeout(t);
  }, [ready, loggedIn, openNotices]);

  // Open the call screen only once the screens below have been drawn
  // (opening it any earlier is what caused "router unavailable before first render").
  // Never open a second call screen for a call that's already open.
  // (It checks the call screen that is open right now: a remembered "opened once"
  //  blocked the Answer to a conference re-invite after hanging up.)
  // 2026-12-06: open it AT ONCE, not after a timer. Android pauses the app's timers while it
  // is in the background, and right after Answer on a locked phone (or a closed app) it still
  // counts as background, so the timer never fired and the call was never answered.
  // The 50 ms timer is only the fallback if the screens aren't ready yet.
  useEffect(() => {
    if (!ready || !loggedIn || !answeredCall) return;
    const open = () => {
      // The setup screen's test call: show "All set!" (open the setup screen if it was closed).
      // A test call never needs the lock screen (security audit run 2, 2026-12-16): go back
      // behind it at once, so the parent unlocks the phone to see "All set!".
      if (isTestCall(answeredCall)) {
        leaveLockScreen();
        if (!testAnswered(answeredCall)) router.push({ pathname: '/setup', params: { only: 'test', tested: '1' } });
        return setAnsweredCall(null);
      }
      if (isCallScreenOpen(answeredCall)) return setAnsweredCall(null);
      console.log('HB-answer opening call screen', answeredCall);
      router.push({ pathname: '/call', params: { id: answeredCall } });
      setCallScreenOpen(answeredCall); // so a double Answer can't open two screens
      setAnsweredCall(null);
    };
    try {
      open();
    } catch (e) {
      console.log('HB-answer screens not ready, trying again', String(e));
      const t = setTimeout(open, 50);
      return () => clearTimeout(t);
    }
  }, [ready, loggedIn, answeredCall]);

  // Safety net (security audit 2026-12-06): Answer on a locked phone lets the app show over
  // the lock screen. Only the call screen may stay there: 8 s after leaving it (e.g. the call
  // screen never opened), the app goes back behind the lock screen. (Timers only run while the
  // app is on screen, which is exactly when it matters.)
  // Security audit run 2 (2026-12-16): the 8 s count from the moment the app left the call
  // screen, and moving between other screens doesn't start it again (before, someone holding a
  // locked phone could keep the app open by switching screens). The setup screen is no longer
  // an exception: a test call leaves the lock screen at once (see above).
  const pathname = usePathname();
  const offCallSince = useRef<number | null>(null);
  useEffect(() => {
    if (pathname === '/call' || answeredCall) {
      offCallSince.current = null;
      return;
    }
    if (offCallSince.current === null) offCallSince.current = Date.now();
    const left = Math.max(0, 8000 - (Date.now() - offCallSince.current));
    const t = setTimeout(leaveLockScreen, left);
    return () => clearTimeout(t);
  }, [pathname, answeredCall]);

  if (!ready) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  return (
    <>
      <Stack
        screenOptions={{
          headerShown: false,
          headerStyle: { backgroundColor: colors.card },
          headerTintColor: colors.primary,
          headerTitleStyle: { color: colors.text, fontWeight: '700' },
          contentStyle: { backgroundColor: colors.background },
        }}>
        {/* Logged out */}
        <Stack.Protected guard={!loggedIn && !needsProfile}>
          <Stack.Screen name="login" />
          <Stack.Screen name="signup" />
          <Stack.Screen name="forgot-password" />
        </Stack.Protected>

        {/* Email confirmed, phone number + name still needed */}
        <Stack.Protected guard={!loggedIn && needsProfile}>
          <Stack.Screen name="profile" />
        </Stack.Protected>

        {/* Logged in */}
        <Stack.Protected guard={loggedIn}>
          <Stack.Screen name="index" />
          <Stack.Screen name="notifications" options={{ headerShown: true, title: t('notif.title') }} />
          <Stack.Screen name="call" options={{ gestureEnabled: false }} />
          <Stack.Screen name="setup" />
          <Stack.Screen name="call-settings" options={{ headerShown: true, title: t('cs.title') }} />
          <Stack.Screen name="delete-account" />
        </Stack.Protected>

        {/* Always open */}
        <Stack.Screen name="language" />
      </Stack>
      {/* Missed-call alerts that arrive while the app is open */}
      <AlertBanner enabled={loggedIn} />
    </>
  );
}

export default function RootLayout() {
  return (
    // KeyboardProvider: lets screens scroll the tapped text box above the keyboard.
    <KeyboardProvider>
      <LanguageProvider>
        <AuthProvider>
          <Screens />
          <StatusBar style="dark" />
        </AuthProvider>
      </LanguageProvider>
    </KeyboardProvider>
  );
}
