import { secureStorage } from './secureStorage';
import { createClient } from '@supabase/supabase-js';
import { AppState, Platform } from 'react-native';

// Public values only (from apps/admin/.env). The secret key never goes in an app.
const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

if (!url || !key) {
  throw new Error('Supabase URL or publishable key is missing from apps/admin/.env');
}

export const supabase = createClient(url, key, {
  auth: {
    // Remember the login on this device until "Log out" is pressed (encrypted storage).
    storage: secureStorage,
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
