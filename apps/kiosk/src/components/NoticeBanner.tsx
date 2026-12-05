// A banner at the top of every screen (also during a call) when a parent presses
// "Call me" while the student is logged in (owner, 2026-12-05). Kiosks are locked
// to this app, so Android's own notifications aren't shown: this is the kiosk's
// "push notification". Tap to close; it also goes away by itself after 10 seconds.
// The message stays in Messages as before.
import { MaterialIcons } from '@expo/vector-icons';
import { useEffect, useRef } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSession } from '@/lib/session';
import { colors, radius } from '@/lib/theme';

const SHOW_SECONDS = 10;

export function NoticeBanner() {
  const { alert, dismissAlert } = useSession();
  const slide = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!alert) return;
    slide.setValue(0);
    Animated.timing(slide, { toValue: 1, duration: 250, useNativeDriver: true }).start();
    const t = setTimeout(dismissAlert, SHOW_SECONDS * 1000);
    return () => clearTimeout(t);
  }, [alert, slide, dismissAlert]);

  if (!alert) return null;
  const name = alert.contact_name || 'Your family';
  return (
    <SafeAreaView edges={['top']} style={styles.wrap} pointerEvents="box-none">
      <Animated.View
        style={{
          opacity: slide,
          transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [-40, 0] }) }],
        }}>
        <Pressable style={styles.banner} onPress={dismissAlert} accessibilityRole="alert">
          <MaterialIcons name="notifications-active" size={34} color={colors.primaryText} />
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>{name} asked you to call</Text>
            <Text style={styles.sub}>Tap to close</Text>
          </View>
        </Pressable>
      </Animated.View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1000, elevation: 1000 },
  banner: {
    margin: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 18,
    borderRadius: radius,
    backgroundColor: colors.primary,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 8,
  },
  title: { color: colors.primaryText, fontSize: 20, fontWeight: '800' },
  sub: { color: colors.primaryText, fontSize: 14, opacity: 0.85, marginTop: 2 },
});
