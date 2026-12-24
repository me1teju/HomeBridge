import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { api } from './api';
import { checkEmail } from './email';
import { forgetThisPhone } from './incoming';

// Parent login: phone number + password (owner's decision; no SMS).
// Sign-up confirms the EMAIL with a code. Forgot password = code by email.
// One phone at a time: logging in here logs out every other phone (the server does it).

const DEVICE_KEY = 'homebridge.device_id';
const CHECK_SECONDS = 60; // how often we check "am I still the active phone?"
const LOGGED_IN_ELSEWHERE = 'You logged in on another phone, so you were logged out here.';

export type Student = {
  student_id: string;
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
  signUp: (phone: string, email: string) => Promise<string | null | 'exists'>;
  confirmSignUp: (email: string, code: string, phone: string, password: string) => Promise<string | null>;
  resendSignUpCode: (phone: string, email: string) => Promise<string | null>;
  saveProfile: (name: string, phone: string) => Promise<string | null>;
  sendResetCode: (email: string) => Promise<string | null>;
  resetPassword: (email: string, code: string, newPassword: string) => Promise<string | null>;
  refresh: () => Promise<void>;
  signOut: (message?: string) => Promise<void>;
  // null = the account is gone (and this phone is logged out); otherwise why not
  deleteAccount: (password: string) => Promise<string | null>;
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

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [home, setHome] = useState<Home | null>(null);
  const [needsProfile, setNeedsProfile] = useState(false);
  const [loggedOutMessage, setLoggedOutMessage] = useState<string | null>(null);
  const busyAuth = useRef(false); // ignore "signed out" events while we're in the middle of logging in
  const leaving = useRef(false); // ...and while we're logging out ourselves

  const signOut = useCallback(async (message?: string) => {
    leaving.current = true;
    try {
      // This phone stops getting this parent's calls (only if it is still this phone's address).
      await forgetThisPhone();
      await api.auth.signOut();
    } finally {
      leaving.current = false;
    }
    setHome(null);
    setNeedsProfile(false);
    setLoggedOutMessage(message ?? null);
  }, []);

  async function deleteAccount(password: string) {
    // The server ends the login with the account: that is us leaving, not "another phone".
    leaving.current = true;
    const { error } = await api.auth.deleteParentAccount(password);
    if (error) {
      leaving.current = false;
      return error.message;
    }
    await signOut('Your account has been deleted.');
    return null;
  }

  // Load the main screen's data, and check this is still the active phone.
  const refresh = useCallback(async () => {
    if (!(await api.auth.getSession())) return;
    const { data: h, error } = await api.parent.home<Home>();
    if (error) {
      if (/Parent account not found/.test(error.message)) {
        setNeedsProfile(true); // signed up and confirmed, but no phone/name yet
        return;
      }
      return; // e.g. no internet: keep what we have
    }
    if (h.parent.active_device_id && h.parent.active_device_id !== (await deviceId())) {
      await signOut(LOGGED_IN_ELSEWHERE);
      return;
    }
    setNeedsProfile(false);
    setHome(h);
  }, [signOut]);

  // At start-up: is there a saved login on this phone?
  useEffect(() => {
    // The server ends a phone's sign-in when the parent logs in on another phone.
    const stop = api.auth.onChange((event) => {
      if (event !== 'SIGNED_OUT' || busyAuth.current || leaving.current) return;
      forgetThisPhone();
      setHome(null);
      setNeedsProfile(false);
      setLoggedOutMessage(LOGGED_IN_ELSEWHERE);
    });
    (async () => {
      // An iPhone keeps the saved login even after the app is deleted, but not the phone's
      // id. Such a left-over login is dropped: a new install starts logged out.
      if (!(await AsyncStorage.getItem(DEVICE_KEY)) && (await api.auth.getSession())) await signOut();
      await refresh();
    })()
      .catch((e) => console.warn('start-up login check failed', e))
      .finally(() => setReady(true));
    // Check now and then, and whenever the app comes back to the screen.
    const t = setInterval(refresh, CHECK_SECONDS * 1000);
    const app = AppState.addEventListener('change', (st) => st === 'active' && refresh());
    return () => {
      stop();
      clearInterval(t);
      app.remove();
    };
  }, [refresh, signOut]);

  async function signIn(phone: string, password: string) {
    busyAuth.current = true;
    try {
      // The server finds the account for this phone number, logs in, and makes this
      // phone the only one.
      const { error } = await api.auth.parentLogin(phone, password, await deviceId());
      if (error) {
        return error.status === 0 ? 'Could not log in. Please check your internet and try again.' : error.message;
      }
      setLoggedOutMessage(null);
      await refresh();
      return null;
    } finally {
      busyAuth.current = false;
    }
  }

  // Sign up, step 1: phone number + email → the server emails a code. The password
  // is not sent yet: it goes with the code, so only whoever reads the mailbox sets it.
  // If the email is already in our system, the parent is just told to sign in
  // instead (owner's decision 2026-11-16).
  async function signUp(phone: string, email: string): Promise<string | null | 'exists'> {
    const { data, error } = await api.auth.parentSignupStart(phone, email.trim());
    if (error) return error.message;
    return data.exists ? 'exists' : null; // null = a code was emailed
  }

  // A new code = the same request again.
  async function resendSignUpCode(phone: string, email: string) {
    const message = await signUp(phone, email);
    return message === 'exists' ? 'This email already has an account. Sign in, or use "Forgot password".' : message;
  }

  // Sign up, before any email is sent: may this mobile number sign up?
  // (It must be a student's contact and not have an account yet; the server decides.)
  async function checkSignUpNumber(phone: string) {
    const { data, error } = await api.auth.parentSignupCheck(phone);
    if (error) {
      if (error.status === 0) return 'Could not check the number. Please check your internet and try again.';
      return error.message; // e.g. "Too many tries from this network…"
    }
    return data.ok ? null : (data.error ?? 'Could not check the number. Please try again.');
  }

  // Sign up, last step: the code from the email + the password → logged in, and the
  // server saves the mobile number (the login ID) with the name the college office
  // gave this contact. If saving the number fails, the "your details" screen opens
  // so they can try again.
  async function confirmSignUp(email: string, code: string, phone: string, password: string) {
    busyAuth.current = true;
    try {
      const { data, error } = await api.auth.parentSignupVerify({
        email: email.trim(),
        code: code.trim(),
        phone,
        password,
        device_id: await deviceId(),
      });
      if (error) return error.message;
      if (data.profile_error) {
        setNeedsProfile(true);
        return null;
      }
      setLoggedOutMessage(null);
      await refresh();
      return null;
    } finally {
      busyAuth.current = false;
    }
  }

  // Backup "your details" screen: phone number + name (the phone number is the login ID).
  async function saveProfile(name: string, phone: string) {
    const { error } = await api.parent.profile(phone, name);
    if (error) return error.message;
    // The parent's details didn't exist at login, so this phone is recorded now.
    await api.parent.claimDevice(await deviceId());
    await refresh();
    return null;
  }

  // Forgot password, step 1: the server only sends a code if this email has a parent account.
  async function sendResetCode(email: string) {
    const problem = await checkEmail(email);
    if (problem) return problem;
    const { data, error } = await api.auth.parentResetStart(email.trim());
    if (error) {
      if (error.status === 0) return 'Could not check the email. Please check your internet and try again.';
      return error.message;
    }
    return data.exists ? null : 'No account found with this email.';
  }

  // Forgot password, step 2: code + new password → logged in.
  async function resetPassword(email: string, code: string, newPassword: string) {
    busyAuth.current = true;
    try {
      const { error } = await api.auth.parentResetVerify({
        email: email.trim(),
        code: code.trim(),
        password: newPassword,
        device_id: await deviceId(),
      });
      if (error) return error.message;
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
        deleteAccount,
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
