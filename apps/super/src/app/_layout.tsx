import { router, Stack, type Href } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { CardReaderHost } from '@/components/CardReaderHost';
import { Loading } from '@/components/ui';
import { AuthProvider, useAuth } from '@/lib/auth';
import { onAlertOpened, startPushAlerts } from '@/lib/pushAlerts';
import { colors } from '@/lib/theme';

function Screens() {
  const { ready, staff, mfa } = useAuth();

  // Checking for a saved login at start-up: show a spinner, not the login form.
  if (!ready) return <Loading />;

  const loggedIn = staff !== null; // only active super users can log in to this app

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
      {/* Only reachable when logged OUT */}
      <Stack.Protected guard={!loggedIn && !mfa}>
        <Stack.Screen name="login" />
        <Stack.Screen name="forgot-password" />
      </Stack.Protected>

      {/* Password done, authenticator code still needed (or first-time setup) */}
      <Stack.Protected guard={!loggedIn && !!mfa}>
        <Stack.Screen name="mfa" />
      </Stack.Protected>

      {/* Logged in (super users) */}
      <Stack.Protected guard={loggedIn}>
        <Stack.Screen name="index" />
        <Stack.Screen name="students/index" options={{ headerShown: true, title: 'Students' }} />
        <Stack.Screen name="students/new" options={{ headerShown: true, title: 'Add student' }} />
        <Stack.Screen name="students/[id]" options={{ headerShown: true, title: 'Student' }} />
        <Stack.Screen name="students/no-card" options={{ headerShown: true, title: 'No card yet' }} />
        <Stack.Screen name="students/give-card" options={{ headerShown: true, title: 'Give card' }} />
        <Stack.Screen name="students/replace-card" options={{ headerShown: true, title: 'Replace card' }} />
        <Stack.Screen name="recharge/[id]" options={{ headerShown: true, title: 'Recharge' }} />
        <Stack.Screen name="history" options={{ headerShown: true, title: 'History' }} />
        <Stack.Screen name="kiosks/index" options={{ headerShown: true, title: 'Kiosks' }} />

        <Stack.Screen name="kiosks/new" options={{ headerShown: true, title: 'Add kiosk' }} />
        <Stack.Screen name="kiosks/[id]" options={{ headerShown: true, title: 'Kiosk' }} />
        <Stack.Screen name="zones/index" options={{ headerShown: true, title: 'Campuses' }} />
        <Stack.Screen name="zones/new" options={{ headerShown: true, title: 'Add campus' }} />
        <Stack.Screen name="zones/[id]" options={{ headerShown: true, title: 'Campus' }} />
        <Stack.Screen name="staff" options={{ headerShown: true, title: 'Super users' }} />
        <Stack.Screen name="insights" options={{ headerShown: true, title: 'Insights' }} />
        <Stack.Screen name="balance-check" options={{ headerShown: true, title: 'Balance check' }} />
        <Stack.Screen name="recharge-limits" options={{ headerShown: true, title: 'Recharge limits' }} />
        {/* Later: trends and analysis screens go here too. */}
      </Stack.Protected>
    </Stack>
    {/* Card reader (NFC cards): listens on every screen; "Simulate card" button in test builds */}
    <CardReaderHost loggedIn={loggedIn} />
    {loggedIn ? <PushAlerts /> : null}
    </>
  );
}

// Recharge-limit push notifications (2026-12-07), only while a super user is logged in:
// save this phone's address, and open Recharge limits when an alert is tapped.
function PushAlerts() {
  useEffect(() => {
    let stop: (() => void) | null = null;
    let gone = false;
    startPushAlerts().then((s) => (gone ? s() : (stop = s)));
    const stopOpen = onAlertOpened(() => router.push('/recharge-limits' as Href));
    return () => {
      gone = true;
      stop?.();
      stopOpen();
    };
  }, []);
  return null;
}

export default function RootLayout() {
  return (
    // KeyboardProvider: lets screens scroll the tapped text box above the keyboard.
    <KeyboardProvider>
      <AuthProvider>
        <Screens />
        <StatusBar style="dark" />
      </AuthProvider>
    </KeyboardProvider>
  );
}
