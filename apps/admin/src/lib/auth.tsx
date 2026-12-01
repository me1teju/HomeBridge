import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { supabase } from './supabase';

// The admin app is used by a TEAM working in a zone, with one shared login per
// zone: Zone ID + 6-digit PIN (no email, no "forgot password"). Only a super
// user can set or change a zone's PIN (in the Super app). Super users don't use
// this app at all.

export type Staff = {
  id: string;
  full_name: string; // the zone's name
  login_id: string; // the Zone ID, e.g. ZONE-01
  role: 'operator';
};

// Every function returns an error message to show, or null if it worked.
type AuthState = {
  ready: boolean; // false while we check for a saved login at start-up
  staff: Staff | null;
  /** Why the app logged itself out (shown on the login screen), or null. */
  loggedOutMessage: string | null;
  signIn: (zoneId: string, pin: string) => Promise<string | null>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

// How often we check that this zone may still be logged in (PIN changed, zone blocked or removed).
const CHECK_SECONDS = 60;

type Check = { staff: Staff } | { problem: string } | { offline: true };

// Is the saved login still a working, active zone?
async function checkLogin(): Promise<Check> {
  // Asks the server (not just the phone): fails if a super user changed the PIN,
  // blocked or removed the zone, which ends all of its logins.
  const { data: u, error } = await supabase.auth.getUser();
  if (error || !u.user) {
    if (error && !error.status) return { offline: true }; // no internet: keep going
    return { problem: 'You were logged out (the PIN was changed or the campus was blocked). Please log in again.' };
  }
  const { data, error: readError } = await supabase
    .from('staff')
    .select('id, full_name, login_id, role, is_active, deleted_at')
    .eq('id', u.user.id)
    .maybeSingle();
  if (readError) return { offline: true };
  if (!data) return { problem: 'This account is not a campus.' };
  if (data.role === 'super_user') return { problem: 'Super users: please use the Hello Bheta Super app.' };
  if (data.deleted_at) return { problem: 'This campus has been removed. Please contact your super user.' };
  if (!data.is_active) return { problem: 'This campus ID is blocked. Please contact your super user.' };
  return { staff: { id: data.id, full_name: data.full_name, login_id: data.login_id, role: 'operator' } };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [staff, setStaff] = useState<Staff | null>(null);
  const [loggedOutMessage, setLoggedOutMessage] = useState<string | null>(null);
  const loggingIn = useRef(false); // ignore "signed out" events while we're logging in

  const endLogin = useCallback(async (message: string | null) => {
    await supabase.auth.signOut({ scope: 'local' }); // this phone only
    setStaff(null);
    setLoggedOutMessage(message);
  }, []);

  // Check the saved login now and then, and whenever the app comes back to the screen.
  const recheck = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    if (!data.session || loggingIn.current) return;
    const r = await checkLogin();
    if ('staff' in r) setStaff(r.staff);
    else if ('problem' in r) await endLogin(r.problem);
  }, [endLogin]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await recheck();
      if (!cancelled) setReady(true);
    })();

    // If the saved login expires or is removed, go back to the login screen.
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' && !loggingIn.current) setStaff(null);
    });
    const t = setInterval(recheck, CHECK_SECONDS * 1000);
    const app = AppState.addEventListener('change', (s) => s === 'active' && recheck());
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
      clearInterval(t);
      app.remove();
    };
  }, [recheck]);

  // Log in: the server (zone-login) checks the Zone ID + PIN and counts wrong tries.
  async function signIn(zoneId: string, pin: string) {
    loggingIn.current = true;
    try {
      const { data, error } = await supabase.functions.invoke('zone-login', {
        body: { zone_id: zoneId.trim(), pin: pin.trim() },
      });
      if (error) {
        try {
          const body = await (error as { context?: Response }).context?.json();
          if (body?.error) return body.error as string;
        } catch {}
        return 'Could not log in. Please check your internet and try again.';
      }
      const { error: setErr } = await supabase.auth.setSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token,
      });
      if (setErr) return setErr.message;
      const r = await checkLogin();
      if (!('staff' in r)) {
        await supabase.auth.signOut({ scope: 'local' });
        return 'problem' in r ? r.problem : 'Could not log in. Please try again.';
      }
      setLoggedOutMessage(null);
      setStaff(r.staff);
      return null;
    } finally {
      loggingIn.current = false;
    }
  }

  async function signOut() {
    await endLogin(null);
  }

  return (
    <AuthContext.Provider value={{ ready, staff, loggedOutMessage, signIn, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
