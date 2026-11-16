// Kiosk lockdown, from the app's side. The Android code is in android/.
// In the browser, Expo Go or on a phone without the new build, the native part
// is missing: everything then does nothing and says "not a kiosk phone".
import { requireOptionalNativeModule } from 'expo';

type Native = {
  isDeviceOwner(): boolean;
  isLocked(): boolean;
  lock(): Promise<boolean>;
  unlock(): Promise<boolean>;
  openSettings(which: 'wifi' | 'settings'): Promise<void>;
  removeKioskSetup(): Promise<boolean>;
};

const native = requireOptionalNativeModule<Native>('KioskLock');

// Is this phone set up as a kiosk (Device Owner)? Only then can it lock.
export function isKioskPhone(): boolean {
  try {
    return native?.isDeviceOwner() ?? false;
  } catch {
    return false;
  }
}
export function isLocked(): boolean {
  try {
    return native?.isLocked() ?? false;
  } catch {
    return false;
  }
}
export async function lock(): Promise<boolean> {
  return (await native?.lock()) ?? false;
}
export async function unlock(): Promise<boolean> {
  return (await native?.unlock()) ?? false;
}
export async function openSettings(which: 'wifi' | 'settings') {
  await native?.openSettings(which);
}
export async function removeKioskSetup(): Promise<boolean> {
  return (await native?.removeKioskSetup()) ?? false;
}
