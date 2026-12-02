// The phone's own NFC reader. The ONLY file that touches react-native-nfc-manager;
// screens use services/cardReader.ts instead. (Browser version: nfcDevice.ts.)
//
// The library throws as soon as it is imported when its native part is missing (Expo Go,
// or a phone build made before it was added), so it is loaded only after checking.
import { Platform, TurboModuleRegistry } from 'react-native';

type NfcLib = typeof import('react-native-nfc-manager');

export type NfcDevice = {
  isSupported(): Promise<boolean>;
  isEnabled(): Promise<boolean>;
  openSettings(): Promise<void>;
  /** Start listening; onUid gets the raw UID text of every card. */
  start(onUid: (raw: string) => void): Promise<void>;
  stop(): Promise<void>;
};

let lib: NfcLib | null | undefined; // undefined = not loaded yet

function load(): NfcLib | null {
  if (lib !== undefined) return lib;
  lib = null;
  if (Platform.OS !== 'android') return lib; // the Campus app is Android-only
  try {
    if (!TurboModuleRegistry.get('NfcManager')) return lib; // native part missing
    lib = require('react-native-nfc-manager') as NfcLib;
  } catch {
    lib = null;
  }
  return lib;
}

let started: Promise<unknown> | null = null;

/** The phone's NFC reader, or null when this app build can't use it (e.g. Expo Go). */
export function getNfcDevice(): NfcDevice | null {
  const m = load();
  if (!m) return null;
  const Nfc = m.default;
  const ensureStarted = () => (started ??= Nfc.start().catch(() => (started = null)));

  return {
    async isSupported() {
      try {
        return Boolean(await Nfc.isSupported());
      } catch {
        return false;
      }
    },
    async isEnabled() {
      try {
        await ensureStarted();
        return Boolean(await Nfc.isEnabled());
      } catch {
        return false;
      }
    },
    async openSettings() {
      try {
        await Nfc.goToNfcSetting();
      } catch {}
    },
    async start(onUid) {
      await ensureStarted();
      Nfc.setEventListener(m.NfcEvents.DiscoverTag, (tag: { id?: unknown } | null) => {
        if (tag && typeof tag.id === 'string' && tag.id) onUid(tag.id);
      });
      // Android "reader mode" for NFC-A cards only: no system sound, no NDEF check, so Android
      // and other NFC apps don't react to our cards while this app is open.
      // Only the UID is read: no sectors, no keys.
      await Nfc.registerTagEvent({
        isReaderModeEnabled: true,
        readerModeFlags:
          m.NfcAdapter.FLAG_READER_NFC_A |
          m.NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK |
          m.NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS,
        readerModeDelay: 250,
      });
    },
    async stop() {
      try {
        Nfc.setEventListener(m.NfcEvents.DiscoverTag, null);
        await Nfc.unregisterTagEvent();
      } catch {}
    },
  };
}
