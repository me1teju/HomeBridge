import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Button } from '@/components/ui';
import { KioskProvider, useKiosk } from '@/lib/kiosk';
import { colors } from '@/lib/theme';

function Screens() {
  const { status, refresh } = useKiosk();

  if (status.state === 'loading') {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  if (status.state === 'error') {
    return (
      <View style={styles.center}>
        <Text style={styles.big}>No connection</Text>
        <Text style={styles.small}>{status.message}</Text>
        <View style={{ width: 260 }}>
          <Button title="Try again" onPress={refresh} />
        </View>
      </View>
    );
  }

  if (status.state === 'disabled') {
    return (
      <View style={styles.center}>
        <Text style={styles.big}>This kiosk is switched off</Text>
        <Text style={styles.small}>{status.kioskName} · Please see the operator.</Text>
      </View>
    );
  }

  const paired = status.state === 'ready';
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
      {/* First start: register this phone with a pairing code */}
      <Stack.Protected guard={!paired}>
        <Stack.Screen name="setup" />
      </Stack.Protected>

      {/* A registered kiosk */}
      <Stack.Protected guard={paired}>
        <Stack.Screen name="index" />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <KioskProvider>
      <Screens />
      <StatusBar style="dark" />
    </KioskProvider>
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
});
