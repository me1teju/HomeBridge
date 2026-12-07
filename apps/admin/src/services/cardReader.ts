// THE card service: every card tap in the app arrives here, whatever read it
// (the phone's NFC now, through our module modules/card-reader; a plug-in USB reader later).
// Screens never use the NFC module directly; they use subscribeToCards() / useCardTap() and,
// for actions that need the card held on the phone, useCardHeld().
//
// What it does with each card:
//   * keeps only the UID, as capital hex ("F1929821"), see cardUid.ts
//   * ignores the same card again within 2 seconds
//   * buzzes briefly
//   * gives it to the screen that subscribed last (the one on top); if no screen is
//     listening it shows "Go to Home to use a card"
//   * remembers which card is on the phone right now, and tells subscribers when it is
//     taken away (correction list item 4: the card must stay on the phone during an action)
// It listens only while the app is on screen (AppState), and recovers quietly from errors.
import { AppState, Linking, Platform, ToastAndroid, Vibration, type AppStateStatus } from 'react-native';
import { isValidUid, normalizeUid } from './cardUid';
import { getNfcDevice } from './nfcDevice';

export type CardListener = (uid: string) => void;

const SAME_CARD_IGNORE_MS = 2000;
const RETRY_MS = 3000;
const BUZZ_MS = 40;

const listeners: CardListener[] = []; // last one = the screen on top
const removalListeners = new Set<CardListener>();
let idleMessage = 'Go to Home to use a card'; // shown when no screen is listening
let lastUid = '';
let lastAt = 0;

// The card touching the phone right now (null = none), and whether the phone can report it
// leaving. If it can't (some phones, or a USB reader later), the card counts as still there.
let onPhone: string | null = null;
let onPhoneWatched = false;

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
function handleCard(raw: string, watching: boolean) {
  try {
    const uid = normalizeUid(raw);
    if (!isValidUid(uid)) {
      toast('This card can’t be used. Please use a student card.');
      return;
    }
    // Found (again): a "removed" signal still waiting for this card was a false alarm.
    if (removalTimer && onPhone === uid) {
      clearTimeout(removalTimer);
      removalTimer = null;
    }
    onPhone = uid;
    onPhoneWatched = watching;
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

// A card left the phone, says the reader. Some phones report a held MIFARE Classic card as
// "removed" and find it again a moment later (their presence check fails, seen on a OnePlus,
// 2026-12-02). So a removal only counts if the same card isn't found again within
// REMOVAL_GRACE_MS; until then it still counts as on the phone.
const REMOVAL_GRACE_MS = 800;
let removalTimer: ReturnType<typeof setTimeout> | null = null;

function handleRemoved(raw: string) {
  const uid = normalizeUid(raw);
  if (onPhone !== uid) return;
  if (removalTimer) clearTimeout(removalTimer);
  removalTimer = setTimeout(() => {
    removalTimer = null;
    if (onPhone !== uid) return;
    onPhone = null;
    removalListeners.forEach((fn) => {
      try {
        fn(uid);
      } catch {}
    });
  }, REMOVAL_GRACE_MS);
}

/** Get every card tap until the returned function is called. The newest subscriber wins. */
export function subscribeToCards(listener: CardListener): () => void {
  listeners.push(listener);
  return () => {
    const i = listeners.lastIndexOf(listener);
    if (i >= 0) listeners.splice(i, 1);
  };
}

/** Be told when a card is taken off the phone (all subscribers hear it). */
export function subscribeToCardRemoval(listener: CardListener): () => void {
  removalListeners.add(listener);
  return () => {
    removalListeners.delete(listener);
  };
}

/**
 * Is this card still on the phone? True when it is, and also when the phone can't tell
 * (then the action isn't stopped for a removal we can't see).
 */
export function isCardOnPhone(uid: string): boolean {
  const u = normalizeUid(uid);
  if (onPhone === u) return true;
  return onPhone === null && lastUid === u && !onPhoneWatched;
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

/**
 * Let the user switch NFC on. Android 10+ has a small NFC panel with the On/Off switch, shown over
 * the app (owner 2026-12-07: the full NFC settings page opened a different page on some phones,
 * where NFC couldn't be switched on). Older phones, or if the panel can't open: the settings page.
 */
export async function openNfcSettings(): Promise<void> {
  if (Platform.OS === 'android' && Number(Platform.Version) >= 29) {
    try {
      await Linking.sendIntent('android.settings.panel.action.NFC');
      return;
    } catch {}
  }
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
    await device.start(handleCard, handleRemoved);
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

/** Pretend a card was tapped (and stays on the phone). Only works when canSimulate is true. */
export function simulateTap(uid: string) {
  if (!canSimulate) return;
  handleCard(uid, true);
}

/** Pretend the card on the phone was taken away. Only works when canSimulate is true. */
export function simulateRemove() {
  if (!canSimulate || !onPhone) return;
  handleRemoved(onPhone);
}

/** The card on the phone right now (for the test-mode button). */
export function cardOnPhone(): string | null {
  return onPhone;
}
