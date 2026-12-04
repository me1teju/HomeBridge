import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { CardReaderHost } from '@/components/CardReaderHost';
import { Loading } from '@/components/ui';
import { AuthProvider, useAuth } from '@/lib/auth';
import { colors } from '@/lib/theme';

function Screens() {
  const { ready, staff } = useAuth();

  // Checking for a saved login at start-up: show a spinner, not the login form.
  if (!ready) return <Loading />;

  const loggedIn = staff !== null;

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
      <Stack.Protected guard={!loggedIn}>
        <Stack.Screen name="login" />
      </Stack.Protected>

      {/* Logged in as a zone (super users use the separate Super app) */}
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
      </Stack.Protected>
    </Stack>
    {/* Card reader (NFC cards): listens on every screen; "Simulate card" button in test builds */}
    <CardReaderHost loggedIn={loggedIn} />
    </>
  );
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
