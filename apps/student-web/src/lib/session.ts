// The student logged in at this kiosk (or nobody). The server checks every
// step; this keeps the screen in step with it and logs out after 2 quiet minutes.
import type { Notice, StudentView } from './types.ts';

export const IDLE_LOGOUT_SECONDS = 120;
export const IDLE_WARNING_SECONDS = 15;
const REFRESH_SECONDS = 15;
const SAVED_KEY = 'hb-student';
const IDLE_MESSAGE = 'You were logged out because nobody touched the screen for 2 minutes.';

type Result<T> = Promise<{ data: T | null; error: { message: string } | null }>;
export type SessionApi = {
  login(studentCode: string): Result<any>;
  loginCard(uid: string): Result<any>;
  session(id: string): Result<any>;
  logout(id: string, reason: 'logout' | 'timeout'): Result<unknown>;
  watch(id: string, onEvent: (event: { type: string }) => void): () => void;
};

export type Session = StudentView & { id: string; cardUid: string | null };
export type SessionState = {
  session: Session | null;
  restoring: boolean; // bringing back a login from before the page was reloaded
  secondsLeft: number; // until automatic logout
  endedMessage: string | null; // why the last session ended, if not by the student
  alert: Notice | null; // a "Call me" that just arrived
};

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function createSessionStore({
  api,
  store,
  now,
  onChange = () => {},
}: {
  api: SessionApi;
  store: Store;
  now: () => number;
  onChange?: () => void;
}) {
  let state: SessionState = {
    session: null,
    restoring: store.getItem(SAVED_KEY) !== null,
    secondsLeft: IDLE_LOGOUT_SECONDS,
    endedMessage: null,
    alert: null,
  };
  let lastTouch = now();
  let lastSaved = 0;
  let lastRefresh = 0;
  let inCall = false;
  let loggingIn = false; // by ID or by card: one at a time
  let stopWatching = () => {};
  let seen = new Set<number>();
  const listeners = new Set<(event: { type: string }) => void>();

  const set = (change: Partial<SessionState>) => {
    state = { ...state, ...change };
    onChange();
  };

  function save() {
    const s = state.session;
    if (!s) return;
    lastSaved = now();
    store.setItem(SAVED_KEY, JSON.stringify({ id: s.id, lastTouch, cardUid: s.cardUid }));
  }

  /** Back to the login screen. */
  function end(message: string | null) {
    stopWatching();
    stopWatching = () => {};
    store.removeItem(SAVED_KEY);
    inCall = false;
    set({ session: null, secondsLeft: IDLE_LOGOUT_SECONDS, endedMessage: message, alert: null });
  }

  function start(id: string, cardUid: string | null, view: StudentView) {
    stopWatching();
    lastRefresh = now();
    seen = new Set(view.notifications.map((n) => n.id)); // old messages don't pop up
    set({
      session: { ...view, id, cardUid },
      secondsLeft: IDLE_LOGOUT_SECONDS,
      endedMessage: null,
      alert: null,
    });
    save();
    stopWatching = api.watch(id, (event) => {
      listeners.forEach((listener) => listener(event));
      void refresh();
    });
  }

  async function refresh() {
    const id = state.session?.id;
    if (!id) return;
    lastRefresh = now();
    const { data, error } = await api.session(id);
    // Logged out, or someone else logged in, while this was on its way.
    const session = state.session;
    if (session?.id !== id) return;
    if (error) {
      if (/blocked|Session ended/i.test(error.message)) end(error.message);
      return; // e.g. no internet: keep showing what we have
    }
    const view = data as StudentView;
    const fresh = view.notifications.filter((n) => n.kind === 'call_me' && !n.read && !seen.has(n.id));
    fresh.forEach((n) => seen.add(n.id));
    set({
      session: { ...view, id, cardUid: session.cardUid },
      alert: fresh.length ? fresh.reduce((a, b) => (a.created_at > b.created_at ? a : b)) : state.alert,
    });
  }

  async function logout(reason: 'logout' | 'timeout' = 'logout') {
    const id = state.session?.id;
    end(reason === 'timeout' ? IDLE_MESSAGE : null);
    if (id) await api.logout(id, reason);
  }

  async function restore() {
    const raw = store.getItem(SAVED_KEY);
    if (!raw) return set({ restoring: false });
    try {
      const saved = JSON.parse(raw) as { id: string; lastTouch: number; cardUid?: string | null };
      if ((now() - saved.lastTouch) / 1000 >= IDLE_LOGOUT_SECONDS) {
        end(IDLE_MESSAGE);
        await api.logout(saved.id, 'timeout');
        return;
      }
      const { data, error } = await api.session(saved.id);
      if (error) return end(/blocked|Session ended/i.test(error.message) ? error.message : null);
      lastTouch = saved.lastTouch;
      start(saved.id, saved.cardUid ?? null, data as StudentView);
    } catch {
      end(null); // unreadable: start at the login screen
    } finally {
      set({ restoring: false });
    }
  }

  function touched() {
    lastTouch = now();
    if (state.secondsLeft !== IDLE_LOGOUT_SECONDS) set({ secondsLeft: IDLE_LOGOUT_SECONDS });
    if (now() - lastSaved > 5000) save();
  }

  return {
    state: () => state,
    refresh,
    restore,
    logout,

    /** null = logged in; otherwise what to show. */
    async login(studentCode: string): Promise<string | null> {
      if (loggingIn) return null;
      loggingIn = true;
      try {
        const { data, error } = await api.login(studentCode);
        if (error) return error.message;
        lastTouch = now();
        start(data.session_id, null, data);
        return null;
      } finally {
        loggingIn = false;
      }
    },

    /** A card was read. null = nothing to say. */
    async card(uid: string): Promise<string | null> {
      if (state.restoring || loggingIn) return null;
      if (state.session) return state.session.cardUid === uid ? null : 'Someone is logged in. Please log out first.';
      loggingIn = true;
      try {
        // A refused card answers {ok: false}, so the server's limit on wrong cards counts.
        const { data, error } = await api.loginCard(uid);
        if (error) return error.message;
        if (!data.ok) return data.message ?? 'This card can’t be used. Please see the operator.';
        lastTouch = now();
        start(data.session_id, uid, data);
        return null;
      } finally {
        loggingIn = false;
      }
    },

    /** Once a second. */
    tick() {
      if (!state.session) return;
      if (inCall) lastTouch = now(); // a call counts as using the kiosk
      const left = IDLE_LOGOUT_SECONDS - Math.floor((now() - lastTouch) / 1000);
      set({ secondsLeft: Math.max(0, left) });
      if (left <= 0) void logout('timeout');
      else if (now() - lastRefresh >= REFRESH_SECONDS * 1000) void refresh();
    },

    touched,

    /**
     * Any tap or key. While "Still there?" shows, only its own button counts:
     * otherwise the warning vanishes and the same tap presses what is under it.
     */
    activity() {
      if (state.session && state.secondsLeft <= IDLE_WARNING_SECONDS) return;
      touched();
    },

    setInCall(on: boolean) {
      inCall = on;
      lastTouch = now();
    },

    dismissAlert: () => set({ alert: null }),

    /** The server's live events, for the call screen. Returns how to stop. */
    onServerEvent(listener: (event: { type: string }) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
