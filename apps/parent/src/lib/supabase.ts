import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import { AppState, Platform } from 'react-native';

// Public values only (from apps/parent/.env). The secret key never goes in an app.
const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

if (!url || !key) {
  throw new Error('Supabase URL or publishable key is missing from apps/parent/.env');
}

// Also used by the iPhone's native "left the call" message when the app is swiped away.
export const supabaseUrl = url;
export const supabaseKey = key;

export const supabase = createClient(url, key, {
  auth: {
    // Remember the login on this phone until "Log out" (or a login on another phone).
    storage: AsyncStorage,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
});

// On phones, only keep the login fresh while the app is open on screen.
if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') supabase.auth.startAutoRefresh();
    else supabase.auth.stopAutoRefresh();
  });
}
