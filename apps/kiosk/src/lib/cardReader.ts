// Browser version of cardReader.native.ts. A browser has no NFC reader: card login works only
// with the Raspberry Pi's front panel (lib/panel.ts), which also reports a card being taken out.
// Must export the same names as the .native file.
import { isPanelConnected, onPanelChange, panelCard } from '@/lib/panel';

export type CardEvents = {
  onCard: (uid: string, watching: boolean) => void;
  onRemoved: (uid: string) => void;
};

/** A panel that drops out gets this long to come back with the same card. */
const PANEL_LOST_MS = 5000;
/** After a card leaves, wait before reporting the next, so the first logout is finished. */
const SWAP_MS = 800;

export function isSupported(): boolean {
  return isPanelConnected();
}

export function isEnabled(): boolean {
  return isPanelConnected();
}

export async function openNfcSettings(): Promise<void> {}

export function startCardReader(events: CardEvents): () => void {
  let reported: string | null = null;
  let removedAt = 0;
  let lost: ReturnType<typeof setTimeout> | null = null;
  let next: ReturnType<typeof setTimeout> | null = null;

  function remove() {
    if (!reported) return;
    const uid = reported;
    reported = null;
    removedAt = Date.now();
    events.onRemoved(uid);
  }

  function check() {
    if (!isPanelConnected()) {
      if (reported && !lost) lost = setTimeout(remove, PANEL_LOST_MS);
      return;
    }
    if (lost) clearTimeout(lost);
    lost = null;
    const uid = panelCard();
    if (next) clearTimeout(next);
    next = null;
    if (uid === reported) return;
    remove();
    if (!uid) return;
    next = setTimeout(
      () => {
        next = null;
        reported = uid;
        events.onCard(uid, true);
      },
      Math.max(0, removedAt + SWAP_MS - Date.now()),
    );
  }

  const stop = onPanelChange(check);
  check();
  return () => {
    stop();
    if (lost) clearTimeout(lost);
    if (next) clearTimeout(next);
  };
}
