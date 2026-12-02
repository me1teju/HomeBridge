// Our own NFC card reader (Android): see android/.../CardReaderModule.kt.
// In the browser, Expo Go or an older build the native part is missing: then this is null,
// and the app uses its test mode ("Simulate card").
import { requireOptionalNativeModule } from 'expo';

export type CardReaderNative = {
  isSupported(): boolean;
  isEnabled(): boolean;
  openSettings(): void;
  start(): void;
  stop(): void;
  addListener(event: 'onCard', fn: (e: { uid: string; watching: boolean }) => void): { remove(): void };
  addListener(event: 'onCardRemoved', fn: (e: { uid: string }) => void): { remove(): void };
};

export const CardReader = requireOptionalNativeModule<CardReaderNative>('CardReader');
