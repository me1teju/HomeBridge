// The phone's NFC reader, for card login (2026-12-12). Uses our module modules/card-reader
// (the same Kotlin code as the Campus and Super apps). Only components/CardLogin.tsx uses this.
// Browser version: cardReader.ts (no NFC there).
//
// What it does:
//   * keeps only the card number (UID) as capital hex, e.g. "F1929821" (same rules as the server)
//   * reports a card the moment it is put on the phone (onCard)
//   * reports when that card is taken away (onRemoved). Some phones briefly "lose" a held card
//     and find it again (seen on a OnePlus, 2026-12-02), so a removal only counts if the same card
//     isn't found again within REMOVAL_GRACE_MS (on top of the module's own 1 s).
//   * listens only while the app is on screen, and starts again quietly after errors
import { AppState, Linking, Platform, type AppStateStatus } from 'react-native';
import { CardReader } from '../../modules/card-reader';

/** 4-byte or 7-byte UIDs, the only kinds the server stores (student_cards.card_uid). */
const UID_PATTERN = /^[0-9A-F]{8}([0-9A-F]{6})?$/;
const REMOVAL_GRACE_MS = 800;
const RETRY_MS = 3000;

export type CardEvents = {
  onCard: (uid: string, watching: boolean) => void; // watching = this phone can report removal
  onRemoved: (uid: string) => void;
};

const device = Platform.OS === 'android' ? CardReader : null;

/** Does this app build include the NFC code, and does this phone have NFC? */
export function isSupported(): boolean {
  try {
    return !!device && device.isSupported();
  } catch {
    return false;
  }
}

/** Is NFC switched on in the phone's settings? */
export function isEnabled(): boolean {
  try {
    return !!device && device.isEnabled();
  } catch {
    return false;
  }
}

/** The small NFC On/Off panel (Android 10+), else the NFC settings page. */
export async function openNfcSettings(): Promise<void> {
  if (Platform.OS === 'android' && Number(Platform.Version) >= 29) {
    try {
      await Linking.sendIntent('android.settings.panel.action.NFC');
      return;
    } catch {}
  }
  try {
    device?.openSettings();
  } catch {}
}

/** Start listening for cards. Returns a function that stops everything. */
export function startCardReader(events: CardEvents): () => void {
  if (!device) return () => {};
  const m = device;
  let running = true;
  let listening = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let onPhone: string | null = null;
  let removalTimer: ReturnType<typeof setTimeout> | null = null;
  let subs: { remove(): void }[] = [];

  function handleCard(raw: string, watching: boolean) {
    const uid = (raw ?? '').replace(/[\s:]/g, '').toUpperCase();
    if (!UID_PATTERN.test(uid)) return;
    if (removalTimer && onPhone === uid) {
      // Found again: the "removed" signal was a false alarm.
      clearTimeout(removalTimer);
      removalTimer = null;
      return;
    }
    if (onPhone === uid) return; // same card, still there
    onPhone = uid;
    try {
      events.onCard(uid, watching);
    } catch {}
  }

  function handleRemoved(raw: string) {
    const uid = (raw ?? '').replace(/[\s:]/g, '').toUpperCase();
    if (onPhone !== uid) return;
    if (removalTimer) clearTimeout(removalTimer);
    removalTimer = setTimeout(() => {
      removalTimer = null;
      if (onPhone !== uid) return;
      onPhone = null;
      try {
        events.onRemoved(uid);
      } catch {}
    }, REMOVAL_GRACE_MS);
  }

  function listen() {
    if (!running || listening) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    try {
      if (!m.isSupported()) return;
      subs.forEach((s) => s.remove());
      subs = [
        m.addListener('onCard', (e) => e.uid && handleCard(e.uid, e.watching === true)),
        m.addListener('onCardRemoved', (e) => e.uid && handleRemoved(e.uid)),
      ];
      m.start();
      listening = true;
    } catch {
      // e.g. NFC switched off, or a passing error: try again shortly, while on screen.
      if (running && AppState.currentState === 'active') retryTimer = setTimeout(listen, RETRY_MS);
    }
  }

  function pause() {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    // Forget the card: while not listening we can't see it leave. A card still in the slot is
    // reported again when listening starts (CardLogin then sees it is the logged-in card).
    if (removalTimer) clearTimeout(removalTimer);
    removalTimer = null;
    onPhone = null;
    if (!listening) return;
    listening = false;
    try {
      m.stop();
    } catch {}
    subs.forEach((s) => s.remove());
    subs = [];
  }

  if (AppState.currentState === 'active') listen();
  const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
    if (state === 'active') {
      // Back on screen (maybe from the NFC settings): start again from fresh. A card still in
      // the slot is then reported again, and counts as the same card.
      pause();
      listen();
    } else if (state === 'background') {
      pause();
    }
  });

  return () => {
    running = false;
    sub.remove();
    if (removalTimer) clearTimeout(removalTimer);
    pause();
  };
}
