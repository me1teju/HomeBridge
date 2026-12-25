// Student cards in a browser. Two kinds of reader:
//  • a USB reader that "types" the card number and Enter, very fast;
//  • Chrome on Android, with the phone's own NFC (Web NFC).
// Card numbers have the same shape as on the server: 8 or 14 hex characters.
// Neither can tell when a card is taken away, so a card only logs in.

const UID = /^[0-9A-F]{8}([0-9A-F]{6})?$/;
const SHORTEST = 8;
/** A reader is far faster than this between keys; a person is far slower. */
const MAX_GAP_MS = 50;
/** A card held on the reader is read again and again. */
const HELD_MS = 3000;

export const normalizeUid = (input: string) => input.replace(/[\s:]/g, '').toUpperCase();

type Handlers = {
  onCard: (uid: string) => void;
  /** Something was read, but it isn't a card number. */
  onUnreadable?: () => void;
};

/** Feed it every key press. True = that Enter ended a reader's burst: don't let the page use it. */
export function createWedge({ onCard, onUnreadable }: Handlers) {
  let typed = '';
  let last = -Infinity;
  return (key: string, at: number): boolean => {
    if (key === 'Shift' || key === 'CapsLock') return false;
    if (at - last > MAX_GAP_MS) typed = '';
    last = at;
    if (key.length === 1) {
      typed += key;
      return false;
    }
    const burst = typed;
    typed = '';
    if (key !== 'Enter' || burst.length < SHORTEST) return false;
    const uid = normalizeUid(burst);
    if (UID.test(uid)) onCard(uid);
    else onUnreadable?.();
    return true;
  };
}

type NfcReader = {
  scan(): Promise<void>;
  onreading: ((event: { serialNumber: string }) => void) | null;
  onreadingerror?: (() => void) | null;
};

export function createNfc(Reader: new () => any, { onCard, onUnreadable }: Handlers, now = Date.now) {
  let last = { uid: '', at: -Infinity };
  return {
    /** Chrome asks for permission the first time: call this from a button press then. */
    async start() {
      const reader = new Reader() as NfcReader;
      reader.onreading = ({ serialNumber }) => {
        const uid = normalizeUid(serialNumber);
        const again = uid === last.uid && now() - last.at < HELD_MS;
        last = { uid, at: now() };
        if (again) return;
        if (UID.test(uid)) onCard(uid);
        else onUnreadable?.();
      };
      reader.onreadingerror = () => onUnreadable?.();
      await reader.scan();
    },
  };
}
