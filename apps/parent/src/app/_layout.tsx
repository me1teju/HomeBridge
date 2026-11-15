import '@/lib/livekit-setup'; // phones: switch on the calling engine first
import { router, Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, View } from 'react-native';
import { AuthProvider, useAuth } from '@/lib/auth';
import { registerForPush, setupCalls, takeAnsweredCall, whenAnswered } from '@/lib/incoming';
import { colors } from '@/lib/theme';

function Screens() {
  const { ready, home, needsProfile } = useAuth();
  const loggedIn = home !== null;

  // A call answered on the ring screen, waiting for the call screen to open.
  const [answeredCall, setAnsweredCall] = useState<string | null>(null);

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
    })();
  }, [loggedIn]);

  // Open the call screen only once the screens below have been drawn
  // (opening it any earlier is what caused "router unavailable before first render").
  useEffect(() => {
    if (!ready || !loggedIn || !answeredCall) return;
    const t = setTimeout(() => {
      router.push({ pathname: '/call', params: { id: answeredCall } });
      setAnsweredCall(null);
    }, 50);
    return () => clearTimeout(t);
  }, [ready, loggedIn, answeredCall]);

  if (!ready) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  return (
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
        <Stack.Screen name="notifications" options={{ headerShown: true, title: 'Notifications' }} />
        <Stack.Screen name="call" options={{ gestureEnabled: false }} />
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
