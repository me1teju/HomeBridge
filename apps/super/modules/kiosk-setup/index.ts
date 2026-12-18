// "Set up kiosk phone" (2026-12-18): our own Android code that sets up a kiosk phone over a
// USB-C cable (android/.../KioskSetupModule.kt). In the browser, Expo Go or a Super app build
// from before this feature the native part is missing: then KioskSetup is null and the screen
// says a newer Super app is needed.
import { requireOptionalNativeModule } from 'expo';

export type SetupResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export type ApkInfo = { path: string; size: number; versionName: string | null; versionCode: number; downloaded: boolean };

export type SetupProgress =
  | { stage: 'download' | 'install'; done: number; total: number }
  | { stage: 'allow' };

export type KioskSetupNative = {
  isSupported(): boolean;
  keepScreenOn(on: boolean): void;
  prepareApk(url: string, certSha256: string, packageName: string): Promise<SetupResult<ApkInfo>>;
  connect(): Promise<SetupResult>;
  shell(command: string): Promise<SetupResult<{ output: string }>>;
  install(path: string): Promise<SetupResult<{ output: string }>>;
  disconnect(): Promise<SetupResult>;
  addListener(event: 'onProgress', fn: (e: SetupProgress) => void): { remove(): void };
};

export const KioskSetup = requireOptionalNativeModule<KioskSetupNative>('KioskSetup');
