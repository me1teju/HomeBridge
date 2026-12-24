import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { forgetThisPhone } from './pushAlerts';
import { api } from './api';

// The Super app is ONLY for super users (email + password, forgot password by
// email code). Zones log in to the separate Admin app with Zone ID + PIN.
export type Staff = {
  id: string;
  full_name: string;
  role: 'super_user';
};

// Two-step login (security audit 2026-12-06): after the password, a super user types the
// 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator…).
// The first time, they set one up. The SERVER enforces it: once a super user has an
// authenticator, a password-only login has no super-user rights (staff_mfa_ok()).
//   enroll: first time; show the setup key, then check one code
//   verify: authenticator already set up; ask for the code
export type MfaStep = { kind: 'enroll'; secret: string; uri: string } | { kind: 'verify' };

// Every function returns an error message to show, or null if it worked.
type AuthState = {
  ready: boolean; // false while we check for a saved login at start-up
  staff: Staff | null;
  mfa: MfaStep | null; // password done, authenticator code still needed
  verifyCode: (code: string) => Promise<string | null>;
  signIn: (email: string, password: string) => Promise<string | null>;
  signOut: () => Promise<void>;
  sendResetCode: (email: string) => Promise<string | null>;
  resetPassword: (email: string, code: string, newPassword: string) => Promise<string | null>;
};

const AuthContext = createContext<AuthState | null>(null);

// The logged-in user's staff record. null = not an active super user. Throws if the server
// can't be asked (no internet).
async function loadStaff(): Promise<Staff | null> {
  const { data, error } = await api.staff.me<{ id: string; full_name: string; role: string; is_active: boolean } | null>();
  if (error) throw error;
  if (!data || !data.is_active || data.role !== 'super_user') return null;
  return { id: data.id, full_name: data.full_name, role: 'super_user' };
}

// After the password: is the authenticator code still needed? Returns the step, or
// null when this login already used a code. Throws if the server can't be asked.
async function nextMfaStep(): Promise<MfaStep | null> {
  if ((await api.auth.getSession())?.aal === 'aal2') return null;
  // Setting up gives a new key (replacing one that was never finished). An account that
  // already has an authenticator is refused (409): ask for its code instead.
  const { data, error } = await api.auth.mfaEnroll();
  if (data) return { kind: 'enroll', secret: data.secret, uri: data.otpauth_url };
  if (error.status === 409) return { kind: 'verify' };
  throw error;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [staff, setStaff] = useState<Staff | null>(null);
  const [mfa, setMfa] = useState<MfaStep | null>(null);
  const pendingStaff = useRef<Staff | null>(null); // checked super user, waiting for the code

  // At start-up: is there a saved login on this device?
  useEffect(() => {
    let cancelled = false;
    // If the server ends the login (any request can find out), go back to the login screen.
    const unsubscribe = api.auth.onChange((event) => {
      if (event === 'SIGNED_OUT') {
        setStaff(null);
        setMfa(null);
        pendingStaff.current = null;
      }
    });
    (async () => {
      if (await api.auth.getSession()) {
        try {
          const s = await loadStaff();
          if (!s) {
            await api.auth.signOut();
          } else {
            const step = await nextMfaStep();
            if (!cancelled) {
              if (step) {
                pendingStaff.current = s;
                setMfa(step);
              } else {
                setStaff(s);
              }
            }
          }
        } catch {
          // Can't check now (no internet): show the login screen, keep the saved login.
        }
      }
      if (!cancelled) setReady(true);
    })();
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  async function finishLogin() {
    try {
      const s = await loadStaff();
      if (!s) {
        await api.auth.signOut();
        return 'This app is for super users only. Campus teams use the Hello Bheta Campus app.';
      }
      const step = await nextMfaStep();
      if (step) {
        pendingStaff.current = s;
        setMfa(step);
        return null; // the layout shows the authenticator screen
      }
      setStaff(s);
      return null;
    } catch {
      await api.auth.signOut();
      return 'Could not check your authenticator. Please try again.';
    }
  }

  // The 6-digit code from the authenticator app. Right → logged in (the login is upgraded
  // to "with code", aal2, which the server needs for super-user rights).
  async function verifyCode(code: string) {
    if (!mfa) return 'Please sign in again.';
    const clean = code.replace(/\D/g, '');
    if (clean.length !== 6) return 'Enter the 6-digit code from your authenticator app.';
    const { error } = await api.auth.mfaVerify(clean);
    if (error) {
      return error.status === 400
        ? 'That code is wrong or too old. Type the code your app shows now.'
        : error.status === 429
          ? error.message // too many tries
          : 'Could not check the code. Please try again.';
    }
    const s = pendingStaff.current;
    pendingStaff.current = null;
    setMfa(null);
    setStaff(s);
    return null;
  }

  async function signIn(email: string, password: string) {
    const { error } = await api.auth.superLogin(email.trim(), password);
    if (!error) return finishLogin();
    if (error.status !== 401) return error.message;
    const known = await api.auth.superEmailExists(email.trim());
    if (known.error) return known.error.message; // e.g. too many tries
    return known.data.exists ? 'Wrong password entered.' : 'No account found with this email.';
  }

  async function signOut() {
    await forgetThisPhone(); // recharge-limit pushes stop reaching this phone (needs the login, so first)
    await api.auth.signOut();
    setStaff(null);
    setMfa(null);
    pendingStaff.current = null;
  }

  // Forgot password, step 1: email a 6-digit code.
  async function sendResetCode(email: string) {
    const { data, error } = await api.auth.superResetStart(email.trim());
    if (error) return error.status === 429 ? 'Too many emails sent. Please wait a while and try again.' : error.message;
    return data.exists ? null : 'No account found with this email.';
  }

  // Forgot password, step 2: check the code, save the new password, log in.
  async function resetPassword(email: string, code: string, newPassword: string) {
    // The server checks the code and saves the password (and signs out every device).
    const { error } = await api.auth.superResetVerify(email.trim(), code.trim(), newPassword);
    if (error) return error.message;
    return signIn(email, newPassword);
  }

  return (
    <AuthContext.Provider value={{ ready, staff, mfa, verifyCode, signIn, signOut, sendResetCode, resetPassword }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
