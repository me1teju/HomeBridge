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
  const isAdmin = staff?.role === 'admin';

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

      {/* Logged in: admins and operators */}
      <Stack.Protected guard={loggedIn}>
        <Stack.Screen name="index" />

        {/* Admins only (operators can't even open these) */}
        <Stack.Protected guard={isAdmin}>
          <Stack.Screen name="students/index" options={{ headerShown: true, title: 'Students' }} />
          <Stack.Screen name="students/new" options={{ headerShown: true, title: 'Add student' }} />
          <Stack.Screen name="students/[id]" options={{ headerShown: true, title: 'Student' }} />
        </Stack.Protected>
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
