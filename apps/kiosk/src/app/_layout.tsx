import '@/lib/livekit-setup'; // phones: switch on the calling engine first
import { router, Stack } from 'expo-router';
import { useEffect, useRef } from 'react';
import { StatusBar } from 'expo-status-bar';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { CardLoginProvider } from '@/components/CardLogin';
import { LockdownOverlays, SecretTap, SetupWifiButton } from '@/components/Lockdown';
import { NoticeBanner } from '@/components/NoticeBanner';
import { PiService } from '@/components/PiService';
import { Button } from '@/components/ui';
import { KioskProvider, useKiosk } from '@/lib/kiosk';
import { LockdownProvider, useLockdown } from '@/lib/lockdown';
import { useOverlayKeys } from '@/lib/panelKeys';
import { IDLE_WARNING_SECONDS, SessionProvider, useSession } from '@/lib/session';
import { colors } from '@/lib/theme';
import { useAutoUpdate } from '@/lib/updates';

// Pi: while "Still there?" shows, any button only answers it (not what is underneath).
function StillThereKeys({ onKey }: { onKey: () => void }) {
  useOverlayKeys(onKey);
  return null;
}

function Screens() {
  const { status, refresh } = useKiosk();
  const { session, restoring, secondsLeft, touched } = useSession();
  const { maintenance } = useLockdown();

  // Over-the-air updates are switched to only while the kiosk is free:
  // paired, nobody logged in, not unlocked by an operator.
  useAutoUpdate(status.state === 'ready' && !restoring && session === null && !maintenance);

  // A student just logged in: always start at the contacts screen
  // (never at a screen the app remembered from before, like an old call).
  const sessionId = session?.id ?? null;
  // (A login brought back after a refresh keeps its screen.)
  const prevSessionId = useRef<string | null>(null);
  const startingUp = useRef(true);
  useEffect(() => {
    if (restoring) return;
    if (startingUp.current) {
      startingUp.current = false; // the restored login (if any): stay where we are
    } else if (sessionId && sessionId !== prevSessionId.current) {
      router.replace('/home');
    }
    prevSessionId.current = sessionId;
  }, [sessionId, restoring]);

  // Wait until we know whether a student was logged in before a refresh,
  // so the app comes back to the same screen.
  if (status.state === 'loading' || (status.state === 'ready' && restoring)) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  if (status.state === 'error') {
    return (
      <View style={styles.center}>
        <SecretTap>
          <Text style={styles.big}>No connection</Text>
        </SecretTap>
        <Text style={styles.small}>{status.message}</Text>
        <View style={{ width: 260 }}>
          <Button title="Try again" onPress={refresh} />
        </View>
        <SetupWifiButton />
      </View>
    );
  }

  if (status.state === 'disabled') {
    return (
      <View style={styles.center}>
        <SecretTap>
          <Text style={styles.big}>This kiosk is switched off</Text>
        </SecretTap>
        <Text style={styles.small}>{status.kioskName} · Please see the operator.</Text>
      </View>
    );
  }

  const paired = status.state === 'ready';
  const loggedIn = session !== null;
  return (
    // Every touch anywhere resets the 2-minute automatic logout.
    <View style={{ flex: 1 }} onTouchStart={touched}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
        {/* First start: register this phone with a pairing code */}
        <Stack.Protected guard={!paired}>
          <Stack.Screen name="setup" />
        </Stack.Protected>

        {/* A registered kiosk, nobody logged in: student login */}
        <Stack.Protected guard={paired && !loggedIn}>
          <Stack.Screen name="index" />
        </Stack.Protected>

        {/* A student is logged in */}
        <Stack.Protected guard={paired && loggedIn}>
          <Stack.Screen name="home" />
          <Stack.Screen name="notifications" />
          <Stack.Screen name="call" options={{ gestureEnabled: false }} />
        </Stack.Protected>
      </Stack>

      {/* "Still there?" warning just before the automatic logout */}
      {loggedIn && secondsLeft <= IDLE_WARNING_SECONDS ? (
        <View style={styles.overlay}>
          <StillThereKeys onKey={touched} />
          <View style={styles.warning}>
            <Text style={styles.big}>Still there?</Text>
            <Text style={styles.small}>You will be logged out in {secondsLeft} seconds.</Text>
            <View style={{ width: 260 }}>
              <Button title="I'm still here" onPress={touched} />
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export default function RootLayout() {
  return (
    // KeyboardProvider: lets screens scroll the tapped text box above the keyboard.
    <KeyboardProvider>
      {/* LockdownProvider: locks the phone on a kiosk phone; operator PIN unlock (Phase 8). */}
      <LockdownProvider>
        <KioskProvider>
          <SessionProvider>
            {/* CardLoginProvider: student card login, only on kiosks set to use it (2026-12-12). */}
            <CardLoginProvider>
              <Screens />
              {/* A parent's "Call me": banner on every screen, also during a call */}
              <NoticeBanner />
              <LockdownOverlays />
              {/* Raspberry Pi: service screen and "Out of order" (nothing on phones) */}
              <PiService />
              <StatusBar style="dark" />
            </CardLoginProvider>
          </SessionProvider>
        </KioskProvider>
      </LockdownProvider>
    </KeyboardProvider>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 8,
    backgroundColor: colors.background,
  },
  big: { fontSize: 26, fontWeight: '800', color: colors.text, textAlign: 'center' },
  small: { fontSize: 16, color: colors.muted, textAlign: 'center' },
  overlay: {
    position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(27, 42, 65, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  warning: {
    backgroundColor: colors.card,
    borderRadius: 16,
    padding: 28,
    alignItems: 'center',
    gap: 8,
    width: '100%',
    maxWidth: 420,
  },
});
