import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Loading } from '@/components/ui';
import { AuthProvider, useAuth } from '@/lib/auth';
import { colors } from '@/lib/theme';

function Screens() {
  const { ready, staff } = useAuth();

  // Checking for a saved login at start-up: show a spinner, not the login form.
  if (!ready) return <Loading />;

  const loggedIn = staff !== null; // only active super users can log in to this app

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        headerStyle: { backgroundColor: colors.card },
        headerTintColor: colors.primary,
        headerTitleStyle: { color: colors.text, fontWeight: '700' },
        contentStyle: { backgroundColor: colors.background },
      }}>
      {/* Only reachable when logged OUT */}
      <Stack.Protected guard={!loggedIn}>
        <Stack.Screen name="login" />
        <Stack.Screen name="forgot-password" />
      </Stack.Protected>

      {/* Logged in (super users) */}
      <Stack.Protected guard={loggedIn}>
        <Stack.Screen name="index" />
        <Stack.Screen name="students/index" options={{ headerShown: true, title: 'Students' }} />
        <Stack.Screen name="students/new" options={{ headerShown: true, title: 'Add student' }} />
        <Stack.Screen name="students/[id]" options={{ headerShown: true, title: 'Student' }} />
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
        {/* Later: trends and analysis screens go here too. */}
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <AuthProvider>
      <Screens />
      <StatusBar style="dark" />
    </AuthProvider>
  );
}
