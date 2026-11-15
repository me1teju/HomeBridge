import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { AuthProvider, useAuth } from '@/lib/auth';

function Screens() {
  const { staff } = useAuth();
  const loggedIn = staff !== null;

  return (
    <Stack screenOptions={{ headerShown: false }}>
      {/* Only reachable when logged OUT */}
      <Stack.Protected guard={!loggedIn}>
        <Stack.Screen name="login" />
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
