// Browser version of cardReader.native.ts: a browser has no NFC reader, so card login isn't
// available there (the login screen says so). Must export the same names as the .native file.
export type CardEvents = {
  onCard: (uid: string, watching: boolean) => void;
  onRemoved: (uid: string) => void;
};

export function isSupported(): boolean {
  return false;
}

export function isEnabled(): boolean {
  return false;
}

export async function openNfcSettings(): Promise<void> {}

export function startCardReader(_events: CardEvents): () => void {
  return () => {};
}
