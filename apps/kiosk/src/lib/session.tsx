import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { isPanelConnected, panelCard } from './panel';
import { supabase } from './supabase';

// The student who is logged in at this kiosk right now (or nobody).
// The server checks every step: the ID must exist, not be blocked, and this
// phone must be a registered kiosk. The kiosk never sees parents' phone numbers.

export const IDLE_LOGOUT_SECONDS = 120; // spec: log out after 2 minutes without a touch
export const IDLE_WARNING_SECONDS = 15; // show "Still there?" this long before
const REFRESH_SECONDS = 15; // re-check balance, notifications, blocking, other-kiosk login
const SAVED_KEY = 'homebridge.student_session';

export type Contact = { slot: 1 | 2 | 3 | 4 | 5; name: string; phone?: string };
export type Notice = {
  id: number;
  kind: 'call_me';
  slot: number | null;
  contact_name: string | null;
  created_at: string;
  read: boolean; // the student has opened the Messages screen since it came
};
// Call prices right now, set by super users (2026-12-07). 0 = free. Missing on an older server.
export type Prices = { video: number; audio: number; free: boolean };
export type StudentView = {
  student: { code: string; name: string; balance: number };
  prices?: Prices;
  contacts: Contact[];
  notifications: Notice[]; // all of the last 7 days
  unread: number; // shown on the home screen
};

// cardUid: the student card that opened this login (card login, 2026-12-12), or null for a typed ID.
// Taking that card out of the slot logs the student out (see components/CardLogin.tsx).
export type LogoutReason = 'logout' | 'timeout' | 'card_removed';

type SessionState = {
  session: (StudentView & { id: string; cardUid: string | null }) | null;
  restoring: boolean; // true while checking for a login saved before a refresh
  secondsLeft: number; // until automatic logout
  login: (studentCode: string) => Promise<string | null>; // error message, or null if it worked
  loginWithCard: (uid: string) => Promise<string | null>; // same, with the card in the slot
  logout: (reason?: LogoutReason) => Promise<void>;
  refresh: () => Promise<void>;
  touched: () => void; // call on every touch to reset the 2-minute timer
  setInCall: (on: boolean) => void; // no automatic logout while a call is running
  endedMessage: string | null; // why the last session ended, if not by the student
  alert: Notice | null; // a "Call me" that just arrived: shown as a banner on every screen
  dismissAlert: () => void;
};

const SessionContext = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState['session']>(null);
  const [restoring, setRestoring] = useState(true); // checking for a saved login at start-up
  const [endedMessage, setEndedMessage] = useState<string | null>(null);
  const lastTouch = useRef(Date.now());
  const lastSaved = useRef(0);
  const inCall = useRef(false);
  const loggingOut = useRef<PromiseLike<unknown> | null>(null); // Pi: the last logout, while on its way
  const [secondsLeft, setSecondsLeft] = useState(IDLE_LOGOUT_SECONDS);

  // Remember the login on the phone, so a refresh or app restart doesn't lose it.
  const savedCard = useRef<string | null>(null); // the card of the saved login, if any
  const save = useCallback((id: string | null) => {
    lastSaved.current = Date.now();
    if (!id) savedCard.current = null;
    const write = id
      ? AsyncStorage.setItem(SAVED_KEY, JSON.stringify({ id, lastTouch: lastTouch.current, cardUid: savedCard.current }))
      : AsyncStorage.removeItem(SAVED_KEY);
    write.catch(() => {}); // not critical
  }, []);

  const sessionId = session?.id ?? null;
  const currentId = useRef<string | null>(null); // the session logged in right now (for late answers)
  currentId.current = sessionId;
  const touched = useCallback(() => {
    lastTouch.current = Date.now();
    // Save the time of the last touch now and then (not on every single touch).
    if (sessionId && Date.now() - lastSaved.current > 5000) save(sessionId);
  }, [sessionId, save]);

  const setInCall = useCallback((on: boolean) => {
    inCall.current = on;
    lastTouch.current = Date.now();
  }, []);

  // Show the login screen again, with a reason.
  const end = useCallback(
    (message: string | null) => {
      currentId.current = null;
      setSession(null);
      setSecondsLeft(IDLE_LOGOUT_SECONDS); // so the next login doesn't flash "Still there?"
      setEndedMessage(message);
      save(null);
    },
    [save],
  );

  // At start-up: was a student logged in before the refresh/restart?
  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(SAVED_KEY);
        if (!raw) return;
        const saved = JSON.parse(raw) as { id: string; lastTouch: number; cardUid?: string | null };
        const idle = (Date.now() - saved.lastTouch) / 1000;
        if (idle >= IDLE_LOGOUT_SECONDS) {
          // Too long ago: close it on the server too.
          await supabase.rpc('kiosk_student_logout', { p_session_id: saved.id, p_reason: 'timeout' });
          return end('You were logged out because nobody touched the screen for 2 minutes.');
        }
        const { data, error } = await supabase.rpc('kiosk_session_view', { p_session_id: saved.id });
        if (error) return end(/blocked|Session ended/i.test(error.message) ? error.message : null);
        lastTouch.current = saved.lastTouch;
        savedCard.current = saved.cardUid ?? null;
        setSession({ id: saved.id, cardUid: saved.cardUid ?? null, ...(data as StudentView) });
      } catch {
        // Saved data unreadable: just start at the login screen.
      } finally {
        setRestoring(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = useCallback(
    async (studentCode: string) => {
      const { data, error } = await supabase.rpc('kiosk_student_login', { p_student_code: studentCode });
      if (error) return error.message;
      lastTouch.current = Date.now();
      setSecondsLeft(IDLE_LOGOUT_SECONDS);
      setEndedMessage(null);
      savedCard.current = null;
      setSession({ id: data.session_id, cardUid: null, ...(data as StudentView) });
      save(data.session_id);
      return null;
    },
    [save],
  );

  // Card login (2026-12-12): the server finds the student from the card's number.
  // It answers {ok: false, message} for a refused card (so its limit on wrong cards counts).
  const loginWithCard = useCallback(
    async (uid: string) => {
      // Pi, quick card swap: finish the first student's logout (it ends their call) first.
      if (isPanelConnected()) await loggingOut.current;
      const { data, error } = await supabase.rpc('kiosk_card_login', { p_uid: uid });
      if (error) return error.message;
      if (!data?.ok) return (data?.message as string) ?? 'This card can’t be used. Please see the operator.';
      lastTouch.current = Date.now();
      setSecondsLeft(IDLE_LOGOUT_SECONDS);
      setEndedMessage(null);
      savedCard.current = uid;
      setSession({ id: data.session_id, cardUid: uid, ...(data as StudentView) });
      save(data.session_id);
      return null;
    },
    [save],
  );

  const logout = useCallback(
    async (reason: LogoutReason = 'logout') => {
      const id = session?.id;
      end(
        reason === 'timeout'
          ? 'You were logged out because nobody touched the screen for 2 minutes.'
          : reason === 'card_removed'
            ? 'You took your card out, so you were logged out.'
            : null,
      );
      // 'card_removed' also ends a running call, on the server.
      if (!id) return;
      const sent = supabase.rpc('kiosk_student_logout', { p_session_id: id, p_reason: reason });
      loggingOut.current = sent.then(
        () => {},
        () => {},
      );
      await loggingOut.current;
    },
    [session?.id, end],
  );

  const refresh = useCallback(async () => {
    if (!session) return;
    const { data, error } = await supabase.rpc('kiosk_session_view', { p_session_id: session.id });
    // Logged out (or someone else logged in) while this check was on its way:
    // ignore the answer, so it can't replace the logout message.
    if (currentId.current !== session.id) return;
    if (error) {
      // Blocked, logged in at another kiosk, or closed: back to the login screen.
      if (/blocked|Session ended/i.test(error.message)) end(error.message);
      return; // other errors (e.g. no internet): keep showing the last data
    }
    setSession((old) =>
      old && old.id === session.id ? { id: old.id, cardUid: old.cardUid, ...(data as StudentView) } : old,
    );
  }, [session, end]);

  // While someone is logged in: count down to automatic logout, and refresh now and then.
  useEffect(() => {
    if (!session) return;
    const tick = setInterval(() => {
      // A call counts as activity. So does a card in the Pi's slot: taking it out logs out.
      const cardThere = !!session.cardUid && isPanelConnected() && panelCard() === session.cardUid;
      if (inCall.current || cardThere) lastTouch.current = Date.now();
      // Saved now and then, so a restart doesn't think nobody was there.
      if (cardThere && Date.now() - lastSaved.current > 5000) save(session.id);
      const left = IDLE_LOGOUT_SECONDS - Math.floor((Date.now() - lastTouch.current) / 1000);
      setSecondsLeft(Math.max(0, left));
      if (left <= 0) logout('timeout');
    }, 1000);
    const again = setInterval(refresh, REFRESH_SECONDS * 1000);
    // Coming back on screen (phone woken up, browser tab shown again): re-check at once.
    // Hidden browser tabs slow their timers down, so the 15-second check can be late.
    const back = AppState.addEventListener('change', (s) => {
      if (s === 'active') refresh();
    });
    return () => {
      clearInterval(tick);
      clearInterval(again);
      back.remove();
    };
  }, [session, logout, refresh, save]);

  // A new "Call me" reaches the kiosk at once (2026-12-05): the server sends a
  // tiny "ping" on this login's own channel when a message is saved (migration
  // kiosk_notice_ping), and the kiosk then fetches its messages. The 15-second
  // check above stays as a backup.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (!sessionId) return;
    const channel = supabase
      .channel(`kiosk-session-${sessionId}`)
      .on('broadcast', { event: 'notice' }, () => {
        refreshRef.current();
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [sessionId]);

  // Banner: a "Call me" that wasn't there before. Messages already waiting at
  // login don't pop up (the home screen counts them).
  const [alert, setAlert] = useState<Notice | null>(null);
  const seen = useRef<{ session: string | null; ids: Set<number> }>({ session: null, ids: new Set() });
  useEffect(() => {
    if (!session) {
      seen.current = { session: null, ids: new Set() };
      setAlert(null);
      return;
    }
    const notices = session.notifications ?? [];
    if (seen.current.session !== session.id) {
      seen.current = { session: session.id, ids: new Set(notices.map((n) => n.id)) };
      return;
    }
    const fresh = notices.filter((n) => n.kind === 'call_me' && !n.read && !seen.current.ids.has(n.id));
    fresh.forEach((n) => seen.current.ids.add(n.id));
    if (fresh.length > 0) {
      setAlert(fresh.reduce((a, b) => (a.created_at > b.created_at ? a : b)));
    }
  }, [session]);
  const dismissAlert = useCallback(() => setAlert(null), []);

  return (
    <SessionContext.Provider
      value={{ session, restoring, secondsLeft, login, loginWithCard, logout, refresh, touched, setInCall, endedMessage, alert, dismissAlert }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
