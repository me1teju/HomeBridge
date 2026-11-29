// The app's language: the parent picks it on the "Select language" screen
// (app/language.tsx) and it is saved on this phone.
// Screens get their words with `const t = useT();` and `t('login.signIn')`.
// Words in {curly brackets} are filled in: t('home.hello', { name: 'Ravi' }).
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { STRINGS, type Lang, type StringKey } from '@/lib/strings';

const STORAGE_KEY = 'hb.language';

// The order of the "Select language" tiles (English, Telugu, Hindi first).
// `letter` is the first letter of each script, shown big on the tile, and
// `name` is written in its own script, so a parent who can't read English
// can still find theirs. `english` is the name in English, shown small.
export const LANGUAGES: { code: Lang; letter: string; name: string; english: string }[] = [
  { code: 'en', letter: 'A', name: 'English', english: 'English' },
  { code: 'te', letter: 'అ', name: 'తెలుగు', english: 'Telugu' },
  { code: 'hi', letter: 'अ', name: 'हिंदी', english: 'Hindi' },
  { code: 'kn', letter: 'ಅ', name: 'ಕನ್ನಡ', english: 'Kannada' },
  { code: 'ml', letter: 'അ', name: 'മലയാളം', english: 'Malayalam' },
  { code: 'ta', letter: 'அ', name: 'தமிழ்', english: 'Tamil' },
  { code: 'pa', letter: 'ਅ', name: 'ਪੰਜਾਬੀ', english: 'Punjabi' },
  { code: 'gu', letter: 'અ', name: 'ગુજરાતી', english: 'Gujarati' },
];

type Value = {
  lang: Lang;
  // null while loading; false = never picked on this phone (first open).
  chosen: boolean | null;
  setLang: (lang: Lang) => Promise<void>;
};

const LanguageContext = createContext<Value>({ lang: 'en', chosen: null, setLang: async () => {} });

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>('en');
  const [chosen, setChosen] = useState<boolean | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY)
      .then((saved) => {
        if (saved && saved in STRINGS) setLangState(saved as Lang);
        setChosen(!!saved);
      })
      .catch(() => setChosen(true)); // can't read it: just stay in English
  }, []);

  const setLang = useCallback(async (next: Lang) => {
    setLangState(next);
    setChosen(true);
    try {
      await AsyncStorage.setItem(STORAGE_KEY, next);
    } catch {}
  }, []);

  return <LanguageContext.Provider value={{ lang, chosen, setLang }}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  return useContext(LanguageContext);
}

// A word or sentence in the chosen language (English if it isn't translated yet).
export function useT() {
  const { lang } = useLanguage();
  return useCallback(
    (key: StringKey, vars?: Record<string, string | number>) => {
      let text = STRINGS[lang][key] ?? STRINGS.en[key];
      if (vars) for (const [k, v] of Object.entries(vars)) text = text.split(`{${k}}`).join(String(v));
      return text;
    },
    [lang],
  );
}
