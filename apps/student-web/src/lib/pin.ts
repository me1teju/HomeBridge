// The operator's unlock PIN (hidden maintenance screen). Checked on the kiosk
// against the server's scrambled copy, so it works without internet.
// 5 wrong PINs: wait 1 minute, then 2, 4, 8… (at most an hour), saved so that
// reloading the page doesn't reset it.

const HASH_KEY = 'hb-unlock-pin';
const WRONG_KEY = 'hb-unlock-wrong';
const PENDING_KEY = 'hb-pending-unlocks';
const MAX_TRIES = 5;
const WAIT_SECONDS = 60;
const MAX_WAIT_SECONDS = 3600;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Wrong = { count: number; until: number; lockouts: number };

function read<T>(store: Store, key: string, fallback: T): T {
  try {
    return (JSON.parse(store.getItem(key) ?? 'null') as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}

const span = (seconds: number) =>
  seconds >= 120 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`;

export function createPinGate({
  store,
  now,
  compare,
}: {
  store: Store;
  now: () => number;
  compare: (pin: string, hash: string) => boolean | Promise<boolean>;
}) {
  return {
    setHash(hash: string | null) {
      if (hash) store.setItem(HASH_KEY, hash);
      else store.removeItem(HASH_KEY);
    },

    /** null = unlocked; otherwise what to tell the operator. */
    async tryPin(pin: string): Promise<string | null> {
      const wrong = read<Wrong>(store, WRONG_KEY, { count: 0, until: 0, lockouts: 0 });
      if (now() < wrong.until) {
        return `Too many wrong PINs. Try again in ${span(Math.ceil((wrong.until - now()) / 1000))}.`;
      }
      const hash = store.getItem(HASH_KEY);
      if (!hash) return 'No unlock PIN is set for this kiosk. A super user can set one in the Super app (Kiosks).';
      let right = false;
      try {
        right = await compare(pin, hash);
      } catch {}
      if (right) {
        store.removeItem(WRONG_KEY);
        return null;
      }
      const count = wrong.count + 1;
      if (count < MAX_TRIES) {
        store.setItem(WRONG_KEY, JSON.stringify({ ...wrong, count }));
        return `Wrong PIN (${MAX_TRIES - count} tries left).`;
      }
      const wait = Math.min(WAIT_SECONDS * 2 ** wrong.lockouts, MAX_WAIT_SECONDS);
      store.setItem(WRONG_KEY, JSON.stringify({ count: 0, until: now() + wait * 1000, lockouts: wrong.lockouts + 1 }));
      return `Wrong PIN. Too many tries: wait ${span(wait)}.`;
    },
  };
}

/** Unlocks are reported to the server; those made offline go later. */
export function createUnlockLog({
  store,
  now,
  send,
}: {
  store: Store;
  now: () => number;
  send: (unlockedAt: string) => Promise<{ error: unknown }>;
}) {
  let flushing: Promise<void> | null = null;
  const pending = () => read<string[]>(store, PENDING_KEY, []);

  async function sendAll() {
    const list = pending();
    const sent = new Set<string>();
    for (const at of list) if (!(await send(at)).error) sent.add(at);
    store.setItem(PENDING_KEY, JSON.stringify(pending().filter((at) => !sent.has(at))));
  }
  const flush = () => (flushing ??= sendAll().finally(() => (flushing = null)));

  return {
    flush,
    async add() {
      store.setItem(PENDING_KEY, JSON.stringify([...pending(), new Date(now()).toISOString()].slice(-50)));
      await flush();
    },
  };
}
