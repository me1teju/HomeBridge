import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Loading } from '@/components/ui';
import { AuthProvider, useAuth } from '@/lib/auth';

function Screens() {
  const { ready, staff } = useAuth();

  // Checking for a saved login at start-up: show a spinner, not the login form.
  if (!ready) return <Loading />;

  const loggedIn = staff !== null;
  return (
    <Stack screenOptions={{ headerShown: false }}>
      {/* Only reachable when logged OUT */}
      <Stack.Protected guard={!loggedIn}>
        <Stack.Screen name="login" />
        <Stack.Screen name="forgot-password" />
      </Stack.Protected>

      {/* Only reachable when logged IN */}
      <Stack.Protected guard={loggedIn}>
        <Stack.Screen name="index" />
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
