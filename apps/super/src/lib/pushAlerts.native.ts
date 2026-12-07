// Push notifications for super users (2026-12-07): recharge-limit alerts reach this phone even
// when the Super app is closed. The server sends them (push Edge Function, kind 'limit_alert')
// to every address saved with super_set_push_token. Tapping one opens Recharge limits.
//
// Firebase is loaded lazily and every call is wrapped: in Expo Go and on Super builds made
// before Firebase was added there is no native Firebase, so these simply do nothing.
// The browser version (pushAlerts.ts) exports the same names and does nothing.
import Constants from 'expo-constants';
import { PermissionsAndroid, Platform } from 'react-native';
import { supabase } from './supabase';

type Messaging = typeof import('@react-native-firebase/messaging');

function firebase(): Messaging | null {
  if (Constants.executionEnvironment === 'storeClient') return null; // Expo Go
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require('@react-native-firebase/messaging') as Messaging;
    m.getMessaging(); // throws if this build has no native Firebase
    return m;
  } catch {
    return null;
  }
}

// After login: ask Android's "Allow notifications?" (Android 13+), then save this phone's
// address for the logged-in super user. Returns a clean-up function.
export async function startPushAlerts(): Promise<() => void> {
  const f = firebase();
  if (!f) return () => {};
  try {
    if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    }
    const m = f.getMessaging();
    const token = await f.getToken(m);
    if (token) await supabase.rpc('super_set_push_token', { p_token: token });
    return f.onTokenRefresh(m, (t: string) => {
      supabase.rpc('super_set_push_token', { p_token: t });
    });
  } catch {
    return () => {};
  }
}

// At logout (before signing out): stop alerts reaching this phone.
export async function forgetThisPhone() {
  const f = firebase();
  if (!f) return;
  try {
    const token = await f.getToken(f.getMessaging());
    if (token) await supabase.rpc('super_clear_push_token', { p_token: token });
  } catch {}
}

// Calls `open` when the app was opened by tapping a recharge-limit alert (from closed or from
// the background). Returns a clean-up function.
export function onAlertOpened(open: () => void): () => void {
  const f = firebase();
  if (!f) return () => {};
  const isAlert = (msg: { data?: Record<string, unknown> } | null) => msg?.data?.type === 'limit_alert';
  try {
    const m = f.getMessaging();
    f.getInitialNotification(m).then((msg) => {
      if (isAlert(msg)) open();
    });
    return f.onNotificationOpenedApp(m, (msg) => {
      if (isAlert(msg)) open();
    });
  } catch {
    return () => {};
  }
}
