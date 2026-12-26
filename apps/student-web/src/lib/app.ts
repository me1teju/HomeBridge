// The running app: the tested pieces (kiosk, session, PIN) connected to the
// server, the browser and Solid's screen updates.
import { createSignal } from 'solid-js';
import { api, appVersion } from './api.ts';
import { createNfc, createWedge } from './cardInput.ts';
import { createKiosk } from './kiosk.ts';
import { pairFromLink, takePairCode } from './pairLink.ts';
import { createPinGate, createUnlockLog } from './pin.ts';
import { unlockAudio } from './ringback.ts';
import { createSessionStore } from './session.ts';

function changes() {
  const [version, setVersion] = createSignal(0);
  return { read: version, bump: () => void setVersion((v) => v + 1) };
}

export const pinGate = createPinGate({
  store: localStorage,
  now: Date.now,
  // Loaded only when the PIN pad is used.
  compare: async (pin, hash) => (await import('bcryptjs')).compare(pin, hash),
});
export const unlocks = createUnlockLog({ store: localStorage, now: Date.now, send: api.kiosk.reportUnlock });

const kioskChanged = changes();
export const kiosk = createKiosk({
  api,
  appVersion,
  onPinHash: (hash) => pinGate.setHash(hash),
  onChange: kioskChanged.bump,
});
export const kioskStatus = () => (kioskChanged.read(), kiosk.state().status);

const sessionChanged = changes();
let lastSession: string | null = null;
export const session = createSessionStore({
  api: {
    login: api.kiosk.login,
    loginCard: api.kiosk.loginCard,
    session: api.kiosk.session,
    logout: api.kiosk.logout,
    watch: api.kiosk.watch,
  },
  store: localStorage,
  now: Date.now,
  onChange: () => {
    sessionChanged.bump();
    const id = session.state().session?.id ?? null;
    if (id !== lastSession) {
      lastSession = id;
      setScreen({ name: 'home' }); // a new login always starts at the contacts
    }
  },
});
export const sessionState = () => (sessionChanged.read(), session.state());

// ---- which screen a logged-in student sees ----
export type Screen =
  | { name: 'home' }
  | { name: 'messages' }
  | { name: 'call'; slot: number; type: 'audio' | 'video' };
export const [screen, setScreen] = createSignal<Screen>({ name: 'home' });

// A double tap must not start two calls.
let lastCallAt = 0;
export function openCall(slot: number, type: 'audio' | 'video') {
  if (Date.now() - lastCallAt < 2000) return;
  lastCallAt = Date.now();
  unlockAudio(); // the tap that allows the ringing tone
  setScreen({ name: 'call', slot, type });
}

// ---- short messages over any screen ----
export const [toast, setToast] = createSignal<string | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function showToast(message: string) {
  setToast(message);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => setToast(null), 4000);
}

export const [maintenance, setMaintenance] = createSignal<'closed' | 'pin' | 'open'>('closed');

// ---- student cards ----
export const [cardError, setCardError] = createSignal<string | null>(null);
/** Goes up for every card read, so the login screen can empty the ID box. */
export const [cardReads, setCardReads] = createSignal(0);

const cardsOn = () => {
  const status = kiosk.state().status;
  return status.state === 'ready' && status.loginMode !== 'id' && maintenance() === 'closed';
};

async function onCard(uid: string) {
  if (!cardsOn()) return;
  setCardReads((n) => n + 1);
  setCardError(null);
  const problem = await session.card(uid);
  if (!problem) return;
  if (session.state().session) showToast(problem);
  else setCardError(problem);
}
function onUnreadable() {
  if (!cardsOn()) return;
  setCardReads((n) => n + 1);
  setCardError('Card not read properly. Please try again, or see the operator.');
}

export const nfcSupported = 'NDEFReader' in window;
export const [nfcOn, setNfcOn] = createSignal(false);
export async function startNfc() {
  if (!nfcSupported || nfcOn()) return;
  try {
    await createNfc((window as any).NDEFReader, { onCard, onUnreadable }).start();
    setNfcOn(true);
  } catch {
    setCardError('This device could not switch on its card reader. Please see the operator.');
  }
}

/** Why the setup link's code was refused, shown on the setup screen. */
export const [pairError, setPairError] = createSignal<string | null>(null);

export function startApp() {
  const hash = location.hash;
  if (takePairCode(hash)) {
    history.replaceState(null, '', location.pathname + location.search); // used once
    void pairFromLink(hash, kiosk).then(setPairError);
  }
  void kiosk.refresh();
  void session.restore();
  void unlocks.flush();
  setInterval(() => void kiosk.refresh(), 60_000);
  // Try again soon while there is nothing to show.
  setInterval(() => {
    const { state } = kiosk.state().status;
    if (state === 'error' || state === 'loading') void kiosk.refresh();
  }, 10_000);
  setInterval(() => session.tick(), 1000);
  setInterval(() => void unlocks.flush(), 60_000);

  const wedge = createWedge({ onCard, onUnreadable });
  window.addEventListener(
    'keydown',
    (event) => {
      session.activity();
      if (cardsOn() && wedge(event.key, event.timeStamp)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );
  window.addEventListener('pointerdown', () => session.activity(), true);
  window.addEventListener('online', () => void kiosk.refresh());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    void kiosk.refresh();
    void session.refresh();
  });
  document.addEventListener('contextmenu', (event) => event.preventDefault());
  // Only if permission was given before; otherwise there is a button for it.
  navigator.permissions
    ?.query({ name: 'nfc' as PermissionName })
    .then((permission) => (permission.state === 'granted' ? startNfc() : undefined))
    .catch(() => {});
}
