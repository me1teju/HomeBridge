import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LANGUAGES, useLanguage, useT } from '@/lib/language';
import { colors, radius } from '@/lib/theme';

// "Select language": opens by itself the first time the app is opened, and
// from the Language button on the login and home screens.
// A grid of tiles, two per row; the language in use is filled in blue.
// The first time (`first=1`, opened by app/_layout.tsx) there is no way back:
// no back arrow, and the phone's Back button and swipe-back do nothing, so a
// language must be picked.
export default function LanguageScreen() {
  const { lang, setLang } = useLanguage();
  const t = useT();
  const first = useLocalSearchParams<{ first?: string }>().first === '1';

  useFocusEffect(
    useCallback(() => {
      if (!first) return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
      return () => sub.remove();
    }, [first]),
  );

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  return (
    <SafeAreaView style={styles.screen}>
      <Stack.Screen options={{ gestureEnabled: !first }} />
      <ScrollView contentContainerStyle={styles.content}>
        {first ? (
          <View style={{ height: 34 }} />
        ) : (
          <Pressable onPress={goBack} style={styles.back} hitSlop={10} accessibilityRole="button">
            <MaterialIcons name="arrow-back" size={26} color={colors.text} />
          </Pressable>
        )}

        <View style={styles.head}>
          <View style={styles.headIcon}>
            <MaterialIcons name="translate" size={30} color={colors.primary} />
          </View>
          <Text style={styles.title}>{t('lang.title')}</Text>
        </View>

        <View style={styles.grid}>
          {LANGUAGES.map((l) => {
            const on = !first && l.code === lang; // first time: nothing picked yet
            return (
              <Pressable
                key={l.code}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={async () => {
                  await setLang(l.code);
                  goBack();
                }}
                style={({ pressed }) => [styles.tile, on && styles.tileOn, pressed && { opacity: 0.75 }]}>
                {on ? (
                  <MaterialIcons name="check-circle" size={22} color="#fff" style={styles.tick} />
                ) : null}
                <Text style={[styles.letter, on && styles.textOn]}>{l.letter}</Text>
                <Text style={[styles.name, on && styles.textOn]}>{l.name}</Text>
                {l.code !== 'en' ? <Text style={[styles.english, on && styles.englishOn]}>{l.english}</Text> : null}
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, width: '100%', maxWidth: 560, alignSelf: 'center' },
  back: { alignSelf: 'flex-start', padding: 4 },
  head: { alignItems: 'center', marginTop: 4, marginBottom: 24 },
  headIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#e8eefc',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  title: { fontSize: 24, fontWeight: '800', color: colors.text, textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 14 },
  tile: {
    width: '48%',
    minHeight: 132,
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 18,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  tick: { position: 'absolute', top: 10, right: 10 },
  letter: { fontSize: 34, fontWeight: '700', color: colors.primary, marginBottom: 6 },
  name: { fontSize: 18, fontWeight: '700', color: colors.text, textAlign: 'center' },
  english: { fontSize: 13, color: colors.muted, marginTop: 4 },
  textOn: { color: '#fff' },
  englishOn: { color: '#dbe4fb' },
});
