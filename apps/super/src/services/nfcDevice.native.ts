// The phone's own NFC reader: our module modules/card-reader (replaced react-native-nfc-manager
// on 2026-12-02 because it couldn't tell when a card is taken away). Screens don't use this
// file; they use services/cardReader.ts. (Browser version: nfcDevice.ts.)
//
// When the native part is missing (Expo Go, or a phone build made before the module was added)
// getNfcDevice() returns null and the app uses its test mode.
import { Platform } from 'react-native';
import { CardReader } from '../../modules/card-reader';

export type NfcDevice = {
  isSupported(): Promise<boolean>;
  isEnabled(): Promise<boolean>;
  openSettings(): Promise<void>;
  /**
   * Start listening. onUid gets each card's UID; `watching` says whether this phone will also
   * report the card leaving (onRemoved).
   */
  start(onUid: (raw: string, watching: boolean) => void, onRemoved: (raw: string) => void): Promise<void>;
  stop(): Promise<void>;
};

let subs: { remove(): void }[] = [];

/** The phone's NFC reader, or null when this app build can't use it (e.g. Expo Go). */
export function getNfcDevice(): NfcDevice | null {
  const m = Platform.OS === 'android' ? CardReader : null;
  if (!m) return null;

  return {
    async isSupported() {
      try {
        return m.isSupported();
      } catch {
        return false;
      }
    },
    async isEnabled() {
      try {
        return m.isEnabled();
      } catch {
        return false;
      }
    },
    async openSettings() {
      try {
        m.openSettings();
      } catch {}
    },
    async start(onUid, onRemoved) {
      subs.forEach((s) => s.remove());
      subs = [
        m.addListener('onCard', (e) => e.uid && onUid(e.uid, e.watching === true)),
        m.addListener('onCardRemoved', (e) => e.uid && onRemoved(e.uid)),
      ];
      m.start();
    },
    async stop() {
      try {
        m.stop();
      } catch {}
      subs.forEach((s) => s.remove());
      subs = [];
    },
  };
}
