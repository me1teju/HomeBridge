import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Loading } from '@/components/ui';
import { AuthProvider, useAuth } from '@/lib/auth';
import { colors } from '@/lib/theme';

function Screens() {
  const { ready, staff } = useAuth();

  // Checking for a saved login at start-up: show a spinner, not the login form.
  if (!ready) return <Loading />;

  const loggedIn = staff !== null;
  const isSuper = staff?.role === 'super_user'; // used later for super-user-only screens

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

      {/* Logged in: operators and super users */}
      <Stack.Protected guard={loggedIn}>
        <Stack.Screen name="index" />
        <Stack.Screen name="students/index" options={{ headerShown: true, title: 'Students' }} />
        <Stack.Screen name="students/new" options={{ headerShown: true, title: 'Add student' }} />
        <Stack.Screen name="students/[id]" options={{ headerShown: true, title: 'Student' }} />
        <Stack.Screen name="recharge" options={{ headerShown: true, title: 'Recharge' }} />
        <Stack.Screen name="history" options={{ headerShown: true, title: 'History' }} />
        <Stack.Screen name="kiosks" options={{ headerShown: true, title: 'Kiosks' }} />

        {/* Later: super-user-only screens (trends and analysis) go inside
            <Stack.Protected guard={isSuper}> ... </Stack.Protected> */}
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
