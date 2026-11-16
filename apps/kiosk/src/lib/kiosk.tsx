import Constants from 'expo-constants';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { saveUnlockPinHash } from './lockdown';
import { supabase } from './supabase';

// Is this phone a registered kiosk? Checked at start-up and every minute.
// The same check is the kiosk's "still online" signal for the admin app.

const STATUS_EVERY_SECONDS = 60;
const APP_VERSION = Constants.expoConfig?.version ?? 'unknown';

type Status =
  | { state: 'loading' }
  | { state: 'error'; message: string } // no internet, or anonymous sign-in switched off
  | { state: 'unpaired' } // show the setup screen
  | { state: 'disabled'; kioskName: string } // switched off by a super user
  | { state: 'ready'; kioskId: string; kioskName: string };

type KioskState = {
  status: Status;
  pair: (code: string) => Promise<string | null>; // returns an error message, or null if it worked
  refresh: () => Promise<void>;
};

const KioskContext = createContext<KioskState | null>(null);

// Make sure the phone has its own login (created once, then kept).
async function ensureSignedIn() {
  const { data } = await supabase.auth.getSession();
  if (data.session) return null;
  const { error } = await supabase.auth.signInAnonymously();
  return error ? error.message : null;
}

export function KioskProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>({ state: 'loading' });

  const refresh = useCallback(async () => {
    const signInError = await ensureSignedIn();
    if (signInError) {
      return setStatus({ state: 'error', message: `Can't connect to the server: ${signInError}` });
    }
    const { data, error } = await supabase.rpc('kiosk_status', { p_app_version: APP_VERSION });
    if (error) {
      // Keep showing the current screen if we were already working; just retry next time.
      setStatus((old) => (old.state === 'ready' ? old : { state: 'error', message: error.message }));
      return;
    }
    if (!data.paired) return setStatus({ state: 'unpaired' });
    // Keep the scrambled unlock PIN on the phone, so the PIN also works offline.
    await saveUnlockPinHash(data.unlock_pin_hash ?? null);
    if (!data.enabled) return setStatus({ state: 'disabled', kioskName: data.kiosk_name });
    setStatus({ state: 'ready', kioskId: data.kiosk_id, kioskName: data.kiosk_name });
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, STATUS_EVERY_SECONDS * 1000);
    return () => clearInterval(t);
  }, [refresh]);

  const pair = useCallback(
    async (code: string) => {
      const { data, error } = await supabase.rpc('pair_kiosk', { p_code: code });
      if (error) return error.message;
      if (!data.ok) return data.error as string;
      await refresh();
      return null;
    },
    [refresh],
  );

  return <KioskContext.Provider value={{ status, pair, refresh }}>{children}</KioskContext.Provider>;
}

export function useKiosk() {
  const ctx = useContext(KioskContext);
  if (!ctx) throw new Error('useKiosk must be used inside KioskProvider');
  return ctx;
}
