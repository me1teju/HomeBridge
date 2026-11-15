import { createClient } from '@supabase/supabase-js';

// Public values only (from apps/admin/.env). The secret key never goes in an app.
const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

if (!url || !key) {
  throw new Error('Supabase URL or publishable key is missing from apps/admin/.env');
}

export const supabase = createClient(url, key, {
  auth: {
    // Spec: "Login, asked every time the app opens". So we don't save the
    // login on the device; closing the app logs you out.
    persistSession: false,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
});
