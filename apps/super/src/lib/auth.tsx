import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { forgetThisPhone } from './pushAlerts';
import { supabase } from './supabase';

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
export type MfaStep =
  | { kind: 'enroll'; factorId: string; secret: string; uri: string }
  | { kind: 'verify'; factorId: string };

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

// true / false, or the server's message when this network asked too often (60 an hour).
async function isStaffEmail(email: string): Promise<boolean | string> {
  const { data, error } = await supabase.rpc('staff_email_exists', { p_email: email.trim() });
  if (error && /too many tries/i.test(error.message)) return error.message;
  return data === true;
}

// Look up the staff record for a logged-in user. null = not an active super user.
async function loadStaff(userId: string): Promise<Staff | null> {
  const { data } = await supabase
    .from('staff')
    .select('id, full_name, role, is_active')
    .eq('id', userId)
    .maybeSingle();
  if (!data || !data.is_active || data.role !== 'super_user') return null;
  return { id: data.id, full_name: data.full_name, role: 'super_user' };
}

// After the password: is the authenticator code still needed? Returns the step, or
// null when this login already used a code. If the server can't set up an authenticator
// (switched off in Supabase), the login goes ahead: the server then doesn't require one.
async function nextMfaStep(): Promise<MfaStep | null> {
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel === 'aal2') return null;

  const { data: factors, error } = await supabase.auth.mfa.listFactors();
  if (error) throw error;
  const verified = factors.totp[0];
  if (verified) return { kind: 'verify', factorId: verified.id };

  // Left over from a setup that was never finished: remove, then start again.
  for (const f of factors.all) {
    if (f.status === 'unverified') await supabase.auth.mfa.unenroll({ factorId: f.id });
  }
  const { data: enrolled, error: enrollError } = await supabase.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName: 'Hello Bheta Super',
    issuer: 'Hello Bheta', // the name the authenticator app shows for this entry
  });
  if (enrollError || !enrolled) {
    console.warn('Authenticator setup not available:', enrollError?.message);
    return null;
  }
  return { kind: 'enroll', factorId: enrolled.id, secret: enrolled.totp.secret, uri: enrolled.totp.uri };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [staff, setStaff] = useState<Staff | null>(null);
  const [mfa, setMfa] = useState<MfaStep | null>(null);
  const pendingStaff = useRef<Staff | null>(null); // checked super user, waiting for the code
  const resetting = useRef(false);

  // At start-up: is there a saved login on this device?
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await supabase.auth.getSession();
      const user = data.session?.user;
      if (user) {
        const s = await loadStaff(user.id);
        if (!s) {
          await supabase.auth.signOut();
        } else {
          try {
            const step = await nextMfaStep();
            if (!cancelled) {
              if (step) {
                pendingStaff.current = s;
                setMfa(step);
              } else {
                setStaff(s);
              }
            }
          } catch {
            await supabase.auth.signOut(); // can't check: log in again
          }
        }
      }
      if (!cancelled) setReady(true);
    })();

    // If the saved login expires or is removed, go back to the login screen.
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' && !resetting.current) {
        setStaff(null);
        setMfa(null);
        pendingStaff.current = null;
      }
    });
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, []);

  async function finishLogin(userId: string) {
    const s = await loadStaff(userId);
    if (!s) {
      await supabase.auth.signOut();
      return 'This app is for super users only. Campus teams use the Hello Bheta Campus app.';
    }
    try {
      const step = await nextMfaStep();
      if (step) {
        pendingStaff.current = s;
        setMfa(step);
        return null; // the layout shows the authenticator screen
      }
    } catch {
      await supabase.auth.signOut();
      return 'Could not check your authenticator. Please try again.';
    }
    setStaff(s);
    return null;
  }

  // The 6-digit code from the authenticator app. Right → logged in (the login is upgraded
  // to "with code", aal2, which the server needs for super-user rights).
  async function verifyCode(code: string) {
    if (!mfa) return 'Please sign in again.';
    const clean = code.replace(/\D/g, '');
    if (clean.length !== 6) return 'Enter the 6-digit code from your authenticator app.';
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: mfa.factorId, code: clean });
    if (error) {
      return error.code === 'mfa_verification_failed' || /invalid/i.test(error.message)
        ? 'That code is wrong or too old. Type the code your app shows now.'
        : error.code === 'over_request_rate_limit'
          ? 'Too many tries. Please wait a few minutes and try again.'
          : 'Could not check the code. Please try again.';
    }
    const s = pendingStaff.current;
    pendingStaff.current = null;
    setMfa(null);
    setStaff(s);
    return null;
  }

  async function signIn(email: string, password: string) {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error || !data.user) {
      if (error?.code === 'invalid_credentials') {
        const known = await isStaffEmail(email);
        if (typeof known === 'string') return known;
        return known ? 'Wrong password entered.' : 'No account found with this email.';
      }
      return error?.message ?? 'Could not sign in. Please try again.';
    }
    return finishLogin(data.user.id);
  }

  async function signOut() {
    await forgetThisPhone(); // recharge-limit pushes stop reaching this phone (needs the login, so first)
    await supabase.auth.signOut();
    setStaff(null);
    setMfa(null);
    pendingStaff.current = null;
  }

  // Forgot password, step 1: email a 6-digit code.
  async function sendResetCode(email: string) {
    const known = await isStaffEmail(email);
    if (typeof known === 'string') return known;
    if (!known) return 'No account found with this email.';
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim());
    if (error) {
      return error.code === 'over_email_send_rate_limit'
        ? 'Too many emails sent. Please wait a while and try again.'
        : error.message;
    }
    return null;
  }

  // Forgot password, step 2: check the code, save the new password, log in.
  async function resetPassword(email: string, code: string, newPassword: string) {
    resetting.current = true;
    try {
      const { data, error } = await supabase.auth.verifyOtp({
        email: email.trim(),
        token: code.trim(),
        type: 'recovery',
      });
      if (error || !data.user) {
        console.warn('Reset code rejected:', error?.code, error?.message); // visible in the dev terminal
        return 'That code is wrong or has expired. Use the code from the newest email.';
      }

      const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
      if (updateError) {
        await supabase.auth.signOut();
        return updateError.code === 'weak_password' || updateError.code === 'same_password'
          ? updateError.message
          : 'Could not save the new password. Please try again.';
      }
      return finishLogin(data.user.id);
    } finally {
      resetting.current = false;
    }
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
