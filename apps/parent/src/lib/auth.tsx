import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { checkEmail } from './email';
import { forgetThisPhone } from './incoming';
import { supabase } from './supabase';

// Parent login: phone number + password (owner's decision; no SMS).
// Sign-up confirms the EMAIL with a code. Forgot password = code by email.
// One phone at a time: logging in here logs out every other phone.

const DEVICE_KEY = 'homebridge.device_id';
const CHECK_SECONDS = 60; // how often we check "am I still the active phone?"

export type Student = {
  student_id: string;
  code: string;
  name: string;
  is_blocked: boolean;
  slot: number;
  my_name: string; // what the operator called this parent, e.g. "Mother"
};
export type Home = {
  parent: { name: string; phone: string; active_device_id: string | null };
  students: Student[];
  unread: number;
};

type AuthState = {
  ready: boolean;
  home: Home | null; // null = logged out
  needsProfile: boolean; // email confirmed, but phone/name not saved yet
  loggedOutMessage: string | null;
  signIn: (phone: string, password: string) => Promise<string | null>;
  // null = this number may sign up; otherwise the reason it can't
  checkSignUpNumber: (phone: string) => Promise<string | null>;
  // null = code sent; 'exists' = this email already has an account (go to sign in)
  signUp: (email: string, password: string) => Promise<string | null | 'exists'>;
  confirmSignUp: (email: string, code: string, phone: string) => Promise<string | null>;
  resendSignUpCode: (email: string) => Promise<string | null>;
  saveProfile: (name: string, phone: string) => Promise<string | null>;
  sendResetCode: (email: string) => Promise<string | null>;
  resetPassword: (email: string, code: string, newPassword: string) => Promise<string | null>;
  refresh: () => Promise<void>;
  signOut: (message?: string) => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

// A random id for this phone, made once and kept.
async function deviceId() {
  let id = await AsyncStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    await AsyncStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

function friendly(error: { code?: string; message: string }) {
  if (error.code === 'over_email_send_rate_limit') return 'Too many emails sent. Please wait a while and try again.';
  if (error.code === 'weak_password') return 'Please choose a stronger password (at least 8 characters).';
  if (error.code === 'user_already_exists' || error.code === 'email_exists')
    return 'This email already has an account. Sign in, or use "Forgot password".';
  return error.message;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [home, setHome] = useState<Home | null>(null);
  const [needsProfile, setNeedsProfile] = useState(false);
  const [loggedOutMessage, setLoggedOutMessage] = useState<string | null>(null);
  const busyAuth = useRef(false); // ignore "signed out" events while we're in the middle of logging in

  const signOut = useCallback(async (message?: string) => {
    // This phone stops getting this parent's calls (only if it is still this phone's address).
    await forgetThisPhone();
    await supabase.auth.signOut({ scope: 'local' });
    setHome(null);
    setNeedsProfile(false);
    setLoggedOutMessage(message ?? null);
  }, []);

  // Load the main screen's data, and check this is still the active phone.
  const refresh = useCallback(async () => {
    const { data: s } = await supabase.auth.getSession();
    if (!s.session) return;
    const { data, error } = await supabase.rpc('parent_home');
    if (error) {
      if (/Parent account not found/.test(error.message)) {
        setNeedsProfile(true); // signed up and confirmed, but no phone/name yet
        return;
      }
      return; // e.g. no internet: keep what we have
    }
    const h = data as Home;
    if (h.parent.active_device_id && h.parent.active_device_id !== (await deviceId())) {
      await signOut('You logged in on another phone, so you were logged out here.');
      return;
    }
    setNeedsProfile(false);
    setHome(h);
  }, [signOut]);

  // Make this phone the only one: remember it, and log out all other phones.
  const claimThisPhone = useCallback(async () => {
    await supabase.rpc('parent_claim_device', { p_device_id: await deviceId() });
    await supabase.auth.signOut({ scope: 'others' });
  }, []);

  // At start-up: is there a saved login on this phone?
  useEffect(() => {
    (async () => {
      await refresh();
      setReady(true);
    })();
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' && !busyAuth.current) {
        setHome(null);
        setNeedsProfile(false);
      }
    });
    // Check now and then, and whenever the app comes back to the screen.
    const t = setInterval(refresh, CHECK_SECONDS * 1000);
    const app = AppState.addEventListener('change', (st) => st === 'active' && refresh());
    return () => {
      sub.subscription.unsubscribe();
      clearInterval(t);
      app.remove();
    };
  }, [refresh]);

  async function signIn(phone: string, password: string) {
    busyAuth.current = true;
    try {
      // The server finds the account for this phone number and logs in.
      const { data, error } = await supabase.functions.invoke('parent-login', { body: { phone, password } });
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
      await claimThisPhone();
      setLoggedOutMessage(null);
      await refresh();
      return null;
    } finally {
      busyAuth.current = false;
    }
  }

  // Sign up, step 1: email + password → Supabase emails a code.
  // If the email is already in our system, we never try the password: the
  // parent is just told to sign in instead (owner's decision 2026-11-16).
  async function signUp(email: string, password: string): Promise<string | null | 'exists'> {
    const { data, error } = await supabase.auth.signUp({ email: email.trim(), password });
    const exists =
      error?.code === 'user_already_exists' ||
      error?.code === 'email_exists' ||
      // Supabase hides "already registered" by returning a user without identities.
      (!error && data.user && (data.user.identities ?? []).length === 0);
    if (exists) return 'exists';
    if (error) return friendly(error);
    return null; // a code was emailed
  }

  async function resendSignUpCode(email: string) {
    const { error } = await supabase.auth.resend({ type: 'signup', email: email.trim() });
    return error ? friendly(error) : null;
  }

  // Sign up, before any email is sent: may this mobile number sign up?
  // (It must be a student's contact and not have an account yet; the server decides.)
  async function checkSignUpNumber(phone: string) {
    // parent_signup_status answers { ok, error } (the old parent_signup_check is server-only
    // since 2026-12-05, so every try counts toward the rate limit).
    const { data, error } = await supabase.rpc('parent_signup_status', { p_phone: phone });
    if (error) {
      if (/fetch|network/i.test(error.message)) return 'Could not check the number. Please check your internet and try again.';
      return error.message; // e.g. "Too many tries from this network…"
    }
    const answer = data as { ok: boolean; error?: string } | null;
    return answer?.ok ? null : answer?.error ?? 'Could not check the number. Please try again.';
  }

  // Sign up, last step: the code from the email → logged in → save the mobile number
  // (the login ID). The server uses the name the college office gave this contact.
  // If saving the number fails, the "your details" screen opens so they can try again.
  async function confirmSignUp(email: string, code: string, phone: string) {
    busyAuth.current = true;
    try {
      const { error } = await supabase.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'signup' });
      if (error) return 'That code is wrong or has expired. Use the code from the newest email.';
      const { error: saveError } = await supabase.rpc('register_parent', { p_phone: phone, p_full_name: '' });
      if (saveError) {
        setNeedsProfile(true);
        return null;
      }
      await claimThisPhone();
      setLoggedOutMessage(null);
      await refresh();
      return null;
    } finally {
      busyAuth.current = false;
    }
  }

  // Backup "your details" screen: phone number + name (the phone number is the login ID).
  async function saveProfile(name: string, phone: string) {
    const { error } = await supabase.rpc('register_parent', { p_phone: phone, p_full_name: name });
    if (error) return error.message;
    await claimThisPhone();
    await refresh();
    return null;
  }

  // Forgot password, step 1: only send a code if this email has a parent account.
  async function sendResetCode(email: string) {
    const problem = await checkEmail(email);
    if (problem) return problem;
    const { data: exists, error: checkError } = await supabase.rpc('parent_email_exists', { p_email: email });
    if (checkError) {
      if (/too many tries/i.test(checkError.message)) return checkError.message;
      return 'Could not check the email. Please check your internet and try again.';
    }
    if (!exists) return 'No account found with this email.';
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim());
    return error ? friendly(error) : null;
  }

  // Forgot password, step 2: code + new password → logged in.
  async function resetPassword(email: string, code: string, newPassword: string) {
    busyAuth.current = true;
    try {
      const { error } = await supabase.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'recovery' });
      if (error) return 'That code is wrong or has expired. Use the code from the newest email.';
      const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
      if (updateError) {
        await supabase.auth.signOut({ scope: 'local' });
        return friendly(updateError);
      }
      await claimThisPhone();
      setLoggedOutMessage(null);
      await refresh();
      return null;
    } finally {
      busyAuth.current = false;
    }
  }

  return (
    <AuthContext.Provider
      value={{
        ready,
        home,
        needsProfile,
        loggedOutMessage,
        signIn,
        checkSignUpNumber,
        signUp,
        confirmSignUp,
        resendSignUpCode,
        saveProfile,
        sendResetCode,
        resetPassword,
        refresh,
        signOut,
      }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
