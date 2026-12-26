// Small building blocks shared by every screen, so they all look the same.
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
// Scrolls the tapped text box above the on-screen keyboard (Android and iPhone).
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { colors, radius } from '@/lib/theme';

// Space kept between the tapped text box and the top of the keyboard, so the
// next thing below it (often the Save or Login button) can be seen too.
const KEYBOARD_GAP = 60;

// What a touched button looks like, the same everywhere.
export const pressedStyle = { opacity: 0.75, transform: [{ scale: 0.97 }] };

// A centred white card, used for login-style screens.
export function CardScreen({ children }: { children: ReactNode }) {
  return (
    <KeyboardAwareScrollView
      style={styles.screen}
      contentContainerStyle={styles.center}
      keyboardShouldPersistTaps="handled"
      bottomOffset={KEYBOARD_GAP}>
      <View style={styles.card}>{children}</View>
    </KeyboardAwareScrollView>
  );
}

export function Title({ children, subtitle }: { children: ReactNode; subtitle?: string }) {
  return (
    <View style={{ marginBottom: 8 }}>
      <Text style={styles.title}>{children}</Text>
      {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
    </View>
  );
}

// A labelled text box. Password boxes (secureTextEntry) get an eye button
// to show or hide what was typed, like Gmail.
export function Field({ label, secureTextEntry, ...input }: { label: string } & TextInputProps) {
  const [visible, setVisible] = useState(false);
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <View>
        <TextInput
          style={[styles.input, secureTextEntry && styles.inputWithEye]}
          placeholderTextColor={colors.muted}
          secureTextEntry={secureTextEntry && !visible}
          {...input}
        />
        {secureTextEntry ? (
          <Pressable
            onPress={() => setVisible((v) => !v)}
            style={styles.eye}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={visible ? 'Hide password' : 'Show password'}>
            <MaterialIcons name={visible ? 'visibility-off' : 'visibility'} size={22} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function Button({
  title,
  onPress,
  disabled,
  busy,
  variant = 'primary',
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  variant?: 'primary' | 'secondary' | 'danger' | 'link';
}) {
  if (variant === 'link') {
    return (
      <Pressable onPress={onPress} disabled={disabled} style={styles.link}>
        <Text style={styles.linkText}>{title}</Text>
      </Pressable>
    );
  }
  const off = disabled || busy;
  const look =
    variant === 'secondary' ? styles.buttonSecondary : variant === 'danger' ? styles.buttonDanger : null;
  const textLook =
    variant === 'secondary' ? styles.buttonSecondaryText : variant === 'danger' ? styles.buttonDangerText : null;
  return (
    <Pressable
      style={({ pressed }) => [styles.button, look, off && styles.buttonOff, pressed && pressedStyle]}
      onPress={onPress}
      disabled={off}
      accessibilityRole="button">
      {busy ? (
        <ActivityIndicator color={variant === 'primary' ? colors.primaryText : colors.primary} />
      ) : (
        <Text style={[styles.buttonText, textLook]}>{title}</Text>
      )}
    </Pressable>
  );
}

// A normal scrolling page with a max width (looks good on phone and computer).
export function Page({ children }: { children: ReactNode }) {
  return (
    <KeyboardAwareScrollView
      style={styles.screen}
      contentContainerStyle={styles.page}
      keyboardShouldPersistTaps="handled"
      bottomOffset={KEYBOARD_GAP}>
      {children}
    </KeyboardAwareScrollView>
  );
}

// A white box with an optional heading, for grouping things on a page.
export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View style={styles.box}>
      {title ? <Text style={styles.boxTitle}>{title}</Text> : null}
      {children}
    </View>
  );
}

export function Badge({ text, tone = 'neutral' }: { text: string; tone?: 'neutral' | 'danger' | 'success' }) {
  const look = tone === 'danger' ? styles.badgeDanger : tone === 'success' ? styles.badgeSuccess : styles.badgeNeutral;
  return <Text style={[styles.badge, look]}>{text}</Text>;
}

export function Message({ text, kind = 'error' }: { text: string | null; kind?: 'error' | 'success' }) {
  if (!text) return null;
  return <Text style={[styles.message, kind === 'error' ? styles.error : styles.success]}>{text}</Text>;
}

export function Loading() {
  return (
    <View style={[styles.screen, styles.center]}>
      <ActivityIndicator size="large" color={colors.primary} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  center: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  card: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: colors.card,
    borderRadius: radius,
    padding: 24,
    borderWidth: 1,
    borderColor: colors.border,
  },
  title: { fontSize: 26, fontWeight: '700', color: colors.text },
  subtitle: { fontSize: 15, color: colors.muted, marginTop: 4, marginBottom: 12 },
  label: { fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6, marginTop: 12 },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: colors.text,
    backgroundColor: '#fff',
  },
  inputWithEye: { paddingRight: 48 },
  eye: { position: 'absolute', right: 6, top: 0, bottom: 0, width: 40, alignItems: 'center', justifyContent: 'center' },
  button: {
    marginTop: 22,
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
  },
  buttonOff: { opacity: 0.5 },
  buttonSecondary: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  buttonSecondaryText: { color: colors.primary },
  buttonDanger: { backgroundColor: colors.dangerBg, borderWidth: 1, borderColor: '#f3c4c4' },
  buttonDangerText: { color: colors.danger },
  page: { padding: 16, paddingBottom: 48, width: '100%', maxWidth: 640, alignSelf: 'center' },
  box: {
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    marginBottom: 14,
  },
  boxTitle: { fontSize: 17, fontWeight: '700', color: colors.text, marginBottom: 4 },
  badge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    fontSize: 12,
    fontWeight: '700',
    overflow: 'hidden',
  },
  badgeNeutral: { backgroundColor: '#eef1f5', color: colors.muted },
  badgeDanger: { backgroundColor: colors.dangerBg, color: colors.danger },
  badgeSuccess: { backgroundColor: '#e6f6ec', color: colors.success },
  buttonText: { color: colors.primaryText, fontSize: 16, fontWeight: '700' },
  link: { marginTop: 16, alignSelf: 'center', padding: 4 },
  linkText: { color: colors.primary, fontSize: 15, fontWeight: '600' },
  message: { marginTop: 14, padding: 10, borderRadius: 8, fontSize: 14 },
  error: { backgroundColor: colors.dangerBg, color: colors.danger },
  success: { backgroundColor: '#e6f6ec', color: colors.success },
});
