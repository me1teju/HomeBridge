import { MaterialIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LANGUAGES, useLanguage, useT } from '@/lib/language';
import { colors, radius } from '@/lib/theme';

// "Select language": opens by itself the first time the app is opened, and
// from the Language button on the login and home screens.
// A grid of tiles, two per row; the language in use is filled in blue.
export default function LanguageScreen() {
  const { lang, setLang } = useLanguage();
  const t = useT();

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <Pressable onPress={goBack} style={styles.back} hitSlop={10} accessibilityRole="button">
          <MaterialIcons name="arrow-back" size={26} color={colors.text} />
        </Pressable>

        <View style={styles.head}>
          <View style={styles.headIcon}>
            <MaterialIcons name="translate" size={30} color={colors.primary} />
          </View>
          <Text style={styles.title}>{t('lang.title')}</Text>
        </View>

        <View style={styles.grid}>
          {LANGUAGES.map((l) => {
            const on = l.code === lang;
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
