// A small banner at the top of the screen for missed-call and low-balance
// alerts that arrive while the app is open (Android only shows its own
// notification when the app is closed or in the background).
// Tap it to open Notifications; it hides itself after 8 seconds.
import { MaterialIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type Alert, onAlertWhileOpen } from '@/lib/incoming';
import { colors, radius } from '@/lib/theme';

const SHOW_SECONDS = 8;

export function AlertBanner({ enabled }: { enabled: boolean }) {
  const insets = useSafeAreaInsets();
  const [alert, setAlert] = useState<Alert | null>(null);
  const slide = useRef(new Animated.Value(-200)).current;
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    onAlertWhileOpen((a) => setAlert(a));
    return () => onAlertWhileOpen(() => {});
  }, [enabled]);

  useEffect(() => {
    if (!alert) return;
    Animated.timing(slide, { toValue: 0, duration: 250, useNativeDriver: true }).start();
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(hide, SHOW_SECONDS * 1000);
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alert]);

  function hide() {
    Animated.timing(slide, { toValue: -200, duration: 200, useNativeDriver: true }).start(() => setAlert(null));
  }

  if (!alert || !enabled) return null;

  return (
    <Animated.View style={[styles.wrap, { top: insets.top + 8, transform: [{ translateY: slide }] }]}>
      <Pressable
        style={styles.banner}
        onPress={() => {
          hide();
          router.push('/notifications');
        }}>
        <MaterialIcons name="notifications-active" size={26} color={colors.primary} />
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{alert.title}</Text>
          {alert.body ? <Text style={styles.body}>{alert.body}</Text> : null}
        </View>
        <Pressable onPress={hide} hitSlop={12}>
          <MaterialIcons name="close" size={22} color={colors.muted} />
        </Pressable>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 12, right: 12, zIndex: 1000, elevation: 20 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 20,
  },
  title: { color: colors.text, fontSize: 15, fontWeight: '700' },
  body: { color: colors.muted, fontSize: 13, marginTop: 2 },
});
