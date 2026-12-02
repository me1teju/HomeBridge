// Browser version of nfcDevice.native.ts: a browser has no NFC reader.
// Must export the same names as the .native file.
export type NfcDevice = {
  isSupported(): Promise<boolean>;
  isEnabled(): Promise<boolean>;
  openSettings(): Promise<void>;
  start(onUid: (raw: string, watching: boolean) => void, onRemoved: (raw: string) => void): Promise<void>;
  stop(): Promise<void>;
};

export function getNfcDevice(): NfcDevice | null {
  return null;
}
