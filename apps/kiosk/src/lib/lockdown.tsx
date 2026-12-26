// Kiosk lockdown (Phase 8), from the app's side.
//  • On a kiosk phone (Device Owner), the app locks the phone at start-up and
//    whenever it comes back to the front, unless an operator unlocked it.
//  • Unlock: tap the Hello Bheta title 5 times → PIN pad. The PIN is checked on
//    the phone against its scrambled copy (kept from kiosk_status), so it works
//    without internet. 5 wrong PINs → wait 1 minute, then 2, 4, 8… (at most 1 hour).
//    The count is saved on the phone, so restarting the phone doesn't reset it
//    (security audit 2026-12-05).
//  • Unlocked ("maintenance") lasts until "Lock again" or a restart/reboot:
//    a restart always comes back locked (it's only kept in memory).
//  • Each unlock is reported to the server (kiosk_unlocks); unlocks made
//    offline are kept on the phone and sent later.
// The Android part is in modules/kiosk-lock.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { compareSync } from 'bcryptjs';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import * as KioskLock from '../../modules/kiosk-lock';
import { panelRequired } from './panel';
import { supabase } from './supabase';

const PIN_HASH_KEY = 'homebridge.unlock_pin_hash';
const PENDING_KEY = 'homebridge.pending_unlocks';
const WRONG_KEY = 'homebridge.unlock_wrong_tries';
const MAX_TRIES = 5;
const WAIT_SECONDS = 60; // first wait; doubles after each lockout
const MAX_WAIT_SECONDS = 3600;

// Wrong PINs so far: count since the last lockout, waiting until (ms), lockouts in a row.
type WrongTries = { count: number; until: number; lockouts: number };
const NO_WRONG: WrongTries = { count: 0, until: 0, lockouts: 0 };
async function loadWrongTries(): Promise<WrongTries> {
  try {
    const saved = JSON.parse((await AsyncStorage.getItem(WRONG_KEY)) ?? 'null');
    if (saved && typeof saved.count === 'number' && typeof saved.until === 'number') {
      return { count: saved.count, until: saved.until, lockouts: Number(saved.lockouts) || 0 };
    }
  } catch {}
  return { ...NO_WRONG };
}
async function saveWrongTries(w: WrongTries) {
  try {
    await AsyncStorage.setItem(WRONG_KEY, JSON.stringify(w));
  } catch {}
}
const TAPS_TO_OPEN = 5;
const TAP_WINDOW_MS = 3000;

// "Has this phone ever been paired?" (2026-12-18). A kiosk that locks before it is
// paired and has no internet had no way out (no PIN yet): only a factory reset.
// Until the phone is first paired, the setup and "No connection" screens show a
// Wi-Fi button. Once paired (or once it has an unlock PIN) the button never shows
// again, so students can't use it to leave a working kiosk; operators use the PIN.
const PAIRED_KEY = 'homebridge.paired_once';
const pairedListeners = new Set<() => void>();
async function pairedBefore(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(PAIRED_KEY)) === '1' || !!(await AsyncStorage.getItem(PIN_HASH_KEY));
  } catch {
    return true; // can't tell: be safe, no button
  }
}
// Called by the "still online" check (lib/kiosk.tsx) whenever the server says this phone is paired.
export async function markPairedOnce() {
  try {
    await AsyncStorage.setItem(PAIRED_KEY, '1');
  } catch {}
  pairedListeners.forEach((f) => f());
}

// Called by the "still online" check (lib/kiosk.tsx) with the latest scrambled PIN.
export async function saveUnlockPinHash(hash: string | null) {
  try {
    if (hash) await AsyncStorage.setItem(PIN_HASH_KEY, hash);
    else await AsyncStorage.removeItem(PIN_HASH_KEY);
  } catch {}
}

// Send unlock times that couldn't be sent yet (e.g. no internet at the time).
async function sendPendingUnlocks() {
  try {
    const list: string[] = JSON.parse((await AsyncStorage.getItem(PENDING_KEY)) ?? '[]');
    const left: string[] = [];
    for (const at of list) {
      const { error } = await supabase.rpc('kiosk_report_unlock', { p_unlocked_at: at });
      if (error) left.push(at);
    }
    await AsyncStorage.setItem(PENDING_KEY, JSON.stringify(left));
  } catch {}
}
async function reportUnlock() {
  try {
    const list: string[] = JSON.parse((await AsyncStorage.getItem(PENDING_KEY)) ?? '[]');
    list.push(new Date().toISOString());
    await AsyncStorage.setItem(PENDING_KEY, JSON.stringify(list.slice(-50)));
  } catch {}
  await sendPendingUnlocks();
}

type LockdownState = {
  kioskPhone: boolean; // false in the browser, Expo Go, or a phone not set up as a kiosk
  maintenance: boolean; // unlocked by an operator
  pinPadOpen: boolean;
  openPinPad: () => void;
  closePinPad: () => void;
  secretTap: () => void; // count taps on the title; 5 quick taps open the PIN pad
  tryPin: (pin: string) => Promise<string | null>; // error message, or null if unlocked
  lockAgain: () => Promise<void>;
  removeKioskSetup: () => Promise<void>;
  openSettings: (which: 'wifi' | 'settings') => void;
  setupWifi: boolean; // show the Wi-Fi button: a kiosk phone that has never been paired
  openSetupWifi: () => void; // unlock for a moment and open Wi-Fi settings; locks again on return
};

const LockdownContext = createContext<LockdownState | null>(null);

export function LockdownProvider({ children }: { children: ReactNode }) {
  // Re-checked whenever the app comes to the front: the phone may have been made a
  // kiosk (adb) or stopped being one ("Remove kiosk setup") while the app was running.
  const [kioskPhone, setKioskPhone] = useState(() => KioskLock.isKioskPhone());
  const [maintenance, setMaintenance] = useState(false);
  const [pinPadOpen, setPinPadOpen] = useState(false);
  const maintenanceRef = useRef(false);
  maintenanceRef.current = maintenance;
  const taps = useRef<number[]>([]);
  const wrong = useRef<WrongTries>({ ...NO_WRONG });

  // Lock at start-up, and again whenever the app comes back to the front.
  useEffect(() => {
    const lockIfNeeded = () => {
      const owner = KioskLock.isKioskPhone();
      setKioskPhone(owner);
      if (owner && !maintenanceRef.current && !KioskLock.isLocked()) KioskLock.lock().catch(() => {});
    };
    lockIfNeeded();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') lockIfNeeded();
    });
    return () => sub.remove();
  }, []);

  // Never paired yet? Then the setup Wi-Fi button may show (see PAIRED_KEY).
  const [neverPaired, setNeverPaired] = useState(false);
  useEffect(() => {
    let alive = true;
    pairedBefore().then((p) => alive && setNeverPaired(!p));
    const onPaired = () => setNeverPaired(false);
    pairedListeners.add(onPaired);
    return () => {
      alive = false;
      pairedListeners.delete(onPaired);
    };
  }, []);

  const openSetupWifi = useCallback(async () => {
    if (await pairedBefore()) return setNeverPaired(false); // checked again on every tap
    // Settings can't open while locked. The app locks again by itself when it
    // comes back to the front (Back or Home: it is the phone's home screen).
    await KioskLock.unlock();
    // Settings didn't open: the app is still in front, so lock again here.
    KioskLock.openSettings('wifi').catch(() => KioskLock.lock().catch(() => {}));
  }, []);

  // Unlocks made offline: send them now and every minute.
  useEffect(() => {
    sendPendingUnlocks();
    const t = setInterval(sendPendingUnlocks, 60_000);
    return () => clearInterval(t);
  }, []);

  const secretTap = useCallback(() => {
    if (panelRequired) return; // Pi kiosk: staff use the hidden service button instead
    const now = Date.now();
    taps.current = [...taps.current.filter((t) => now - t < TAP_WINDOW_MS), now];
    if (taps.current.length >= TAPS_TO_OPEN) {
      taps.current = [];
      setPinPadOpen(true);
    }
  }, []);

  const tryPin = useCallback(async (pin: string) => {
    const now = Date.now();
    wrong.current = await loadWrongTries(); // saved on the phone: survives a restart
    if (now < wrong.current.until) {
      const left = Math.ceil((wrong.current.until - now) / 1000);
      return `Too many wrong PINs. Try again in ${left >= 120 ? `${Math.ceil(left / 60)} minutes` : `${left} seconds`}.`;
    }
    let hash: string | null = null;
    try {
      hash = await AsyncStorage.getItem(PIN_HASH_KEY);
    } catch {}
    if (!hash) return 'No unlock PIN is set for this kiosk. A super user can set one in the Super app (Kiosks).';
    let ok = false;
    try {
      ok = compareSync(pin, hash);
    } catch {
      ok = false;
    }
    if (!ok) {
      wrong.current.count += 1;
      if (wrong.current.count >= MAX_TRIES) {
        const wait = Math.min(WAIT_SECONDS * 2 ** wrong.current.lockouts, MAX_WAIT_SECONDS);
        wrong.current = { count: 0, until: now + wait * 1000, lockouts: wrong.current.lockouts + 1 };
        await saveWrongTries(wrong.current);
        return `Wrong PIN. Too many tries: wait ${wait >= 120 ? `${Math.round(wait / 60)} minutes` : `${wait} seconds`}.`;
      }
      await saveWrongTries(wrong.current);
      return `Wrong PIN (${MAX_TRIES - wrong.current.count} tries left).`;
    }
    wrong.current = { ...NO_WRONG };
    await saveWrongTries(wrong.current);
    await KioskLock.unlock();
    setMaintenance(true);
    setPinPadOpen(false);
    reportUnlock();
    return null;
  }, []);

  const lockAgain = useCallback(async () => {
    setMaintenance(false);
    if (kioskPhone) await KioskLock.lock();
  }, [kioskPhone]);

  const removeKioskSetup = useCallback(async () => {
    await KioskLock.removeKioskSetup();
    // No longer a kiosk phone: nothing to unlock any more. If it's made a kiosk
    // again (adb), the next time the app comes to the front it locks by itself.
    setKioskPhone(false);
    setMaintenance(false);
  }, []);

  const value: LockdownState = {
    kioskPhone,
    maintenance,
    pinPadOpen,
    openPinPad: () => setPinPadOpen(true),
    closePinPad: () => setPinPadOpen(false),
    secretTap,
    tryPin,
    lockAgain,
    removeKioskSetup,
    openSettings: (which) => {
      KioskLock.openSettings(which).catch(() => {});
    },
    setupWifi: kioskPhone && neverPaired,
    openSetupWifi,
  };
  return <LockdownContext.Provider value={value}>{children}</LockdownContext.Provider>;
}

export function useLockdown() {
  const ctx = useContext(LockdownContext);
  if (!ctx) throw new Error('useLockdown must be used inside LockdownProvider');
  return ctx;
}
