// Small stand-ins for the server, storage and clock.
export const ok = <T>(data: T) => Promise.resolve({ data, error: null });
export const refused = (message: string, status = 400) =>
  Promise.resolve({ data: null, error: { message, status } });

export function memory(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

export function clockAt(start = 1_000_000) {
  let time = start;
  return { now: () => time, pass: (seconds: number) => void (time += seconds * 1000) };
}

/** Lets promises that are already on their way finish. */
export const settle = () => new Promise((done) => setTimeout(done, 0));
