import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { api } from './api';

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

type StaffRow = {
  id: string;
  full_name: string;
  login_id: string;
  role: 'operator' | 'super_user';
  is_active: boolean;
  deleted_at: string | null;
};

const LOGGED_OUT = 'You were logged out (the PIN was changed or the campus was blocked). Please log in again.';

// Is the saved login still a working, active zone?
async function checkLogin(): Promise<Check> {
  // Asks the server (not just the phone): refused (401) if a super user changed the PIN,
  // blocked or removed the zone, which ends all of its logins.
  const { data, error } = await api.staff.me<StaffRow | null>();
  // Only when the client has dropped the login: that is the server saying so.
  if (error?.status === 401 && !(await api.auth.getSession())) return { problem: LOGGED_OUT };
  if (error) return { offline: true }; // no internet (or a server fault): keep going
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
    await api.auth.signOut(); // this phone only
    setStaff(null);
    setLoggedOutMessage(message);
  }, []);

  // Check the saved login now and then, and whenever the app comes back to the screen.
  const recheck = useCallback(async () => {
    if (!(await api.auth.getSession()) || loggingIn.current) return;
    const r = await checkLogin();
    if ('staff' in r) setStaff(r.staff);
    else if ('problem' in r) await endLogin(r.problem);
  }, [endLogin]);

  useEffect(() => {
    let cancelled = false;
    // If the server ends the login (any request can find out), go back to the login screen.
    // "Log out" also comes through here; endLogin then sets its own message.
    const unsubscribe = api.auth.onChange((event) => {
      if (event === 'SIGNED_OUT' && !loggingIn.current) {
        setStaff(null);
        setLoggedOutMessage(LOGGED_OUT);
      }
    });
    (async () => {
      // Whatever happens, leave the loading screen.
      await recheck().catch(() => {});
      if (!cancelled) setReady(true);
    })();
    const t = setInterval(recheck, CHECK_SECONDS * 1000);
    const app = AppState.addEventListener('change', (s) => s === 'active' && recheck());
    return () => {
      cancelled = true;
      unsubscribe();
      clearInterval(t);
      app.remove();
    };
  }, [recheck]);

  // Log in: the server checks the Zone ID + PIN and counts wrong tries.
  async function signIn(zoneId: string, pin: string) {
    loggingIn.current = true;
    try {
      const { error } = await api.auth.zoneLogin(zoneId.trim(), pin.trim());
      if (error) return error.message;
      const r = await checkLogin();
      if (!('staff' in r)) {
        await api.auth.signOut();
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
