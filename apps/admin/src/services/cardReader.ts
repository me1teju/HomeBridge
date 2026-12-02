// THE card service: every card tap in the app arrives here, whatever read it
// (the phone's NFC now; a plug-in USB reader later). Screens never import
// react-native-nfc-manager; they use subscribeToCards() / useCardTap() instead.
//
// What it does with each card:
//   * keeps only the UID, as capital hex ("F1929821"), see cardUid.ts
//   * ignores the same card again within 2 seconds
//   * buzzes briefly
//   * gives it to the screen that subscribed last (the one on top); if no screen is
//     listening it shows "Go to Home to use a card"
// It listens only while the app is on screen (AppState), and recovers quietly from errors.
import { AppState, Platform, ToastAndroid, Vibration, type AppStateStatus } from 'react-native';
import { isValidUid, normalizeUid } from './cardUid';
import { getNfcDevice } from './nfcDevice';

export type CardListener = (uid: string) => void;

const SAME_CARD_IGNORE_MS = 2000;
const RETRY_MS = 3000;
const BUZZ_MS = 40;

const listeners: CardListener[] = []; // last one = the screen on top
let idleMessage = 'Go to Home to use a card'; // shown when no screen is listening
let lastUid = '';
let lastAt = 0;

function toast(message: string) {
  if (Platform.OS === 'android') ToastAndroid.show(message, ToastAndroid.SHORT);
  else console.info(message);
}

/** What a card tap says when no screen is listening (e.g. "Log in to use a card" when logged out). */
export function setIdleMessage(message: string) {
  idleMessage = message;
}

/** A short message at the bottom of the screen, e.g. "Press Give card or Replace card first". */
export function showCardToast(message: string) {
  toast(message);
}

// Every card, real or simulated, goes through here.
function handleCard(raw: string) {
  try {
    const uid = normalizeUid(raw);
    if (!isValidUid(uid)) {
      toast('This card can’t be used. Please use a student card.');
      return;
    }
    const now = Date.now();
    const repeat = uid === lastUid && now - lastAt < SAME_CARD_IGNORE_MS;
    lastUid = uid;
    lastAt = now;
    if (repeat) return;

    Vibration.vibrate(BUZZ_MS);
    const listener = listeners[listeners.length - 1];
    if (listener) listener(uid);
    else toast(idleMessage);
  } catch {
    // A screen's handler failed: keep the reader going.
  }
}

/** Get every card tap until the returned function is called. The newest subscriber wins. */
export function subscribeToCards(listener: CardListener): () => void {
  listeners.push(listener);
  return () => {
    const i = listeners.lastIndexOf(listener);
    if (i >= 0) listeners.splice(i, 1);
  };
}

// ---- The phone's NFC reader --------------------------------------------------

const device = getNfcDevice();

/** Does this phone have NFC, and does this app build include the NFC code? */
export async function isSupported(): Promise<boolean> {
  return device ? device.isSupported() : false;
}

/** Is NFC switched on in the phone's settings? */
export async function isEnabled(): Promise<boolean> {
  return device ? device.isEnabled() : false;
}

/** Open the phone's NFC settings (so the user can switch NFC on). */
export async function openNfcSettings(): Promise<void> {
  if (device) await device.openSettings();
}

let running = false; // between startCardReader() and its stop
let listening = false; // the phone's reader is on right now
let retryTimer: ReturnType<typeof setTimeout> | null = null;

async function listen() {
  if (!device || !running || listening) return;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  try {
    if (!(await device.isSupported())) return;
    listening = true;
    await device.start(handleCard);
  } catch {
    // e.g. NFC switched off, or a passing error: try again shortly, while on screen.
    listening = false;
    if (running && AppState.currentState === 'active') retryTimer = setTimeout(listen, RETRY_MS);
  }
}

async function pause() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  if (!device || !listening) return;
  listening = false;
  await device.stop();
}

/**
 * Start listening for cards (call once, when the app starts). Listens only while the
 * app is on screen. Returns a function that stops everything.
 */
export function startCardReader(): () => void {
  running = true;
  if (AppState.currentState === 'active') listen();
  const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
    if (state === 'active') {
      // Back on screen (maybe from the NFC settings): start again from fresh.
      pause().then(listen);
    } else if (state === 'background') {
      pause();
    }
  });
  return () => {
    running = false;
    sub.remove();
    pause();
  };
}

// ---- Test mode ---------------------------------------------------------------

/** True in test builds (__DEV__) and wherever the NFC code is missing (e.g. Expo Go). */
export const canSimulate = __DEV__ || device === null;

/** Pretend a card was tapped. Only works when canSimulate is true. */
export function simulateTap(uid: string) {
  if (!canSimulate) return;
  handleCard(uid);
}
