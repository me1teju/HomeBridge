// "Get ready for calls": everything a parent's phone needs so calls from the
// kiosk ring, asked inside the app with Android's own pop-ups where they exist.
// Used by app/setup.tsx (the step-by-step screens) and the home screen card.
// The browser version is setup.ts (nothing to set up there).
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getMessaging, getToken } from '@react-native-firebase/messaging';
import * as Application from 'expo-application';
import * as Device from 'expo-device';
import * as IntentLauncher from 'expo-intent-launcher';
import { Linking, PermissionsAndroid, Platform } from 'react-native';
import * as Ring from '../../modules/call-ring';
import {
  areNotificationsOn,
  canRingFullScreen,
  isBatteryDone,
  openBatterySettings,
  openFullScreenSettings,
  openNotificationSettings,
} from './incoming';
import { supabase } from './supabase';

export const SETUP_SUPPORTED = Ring.available;

// ---- Shown once after login ----
const SEEN_KEY = 'homebridge.setup_seen';
export async function setupSeen() {
  return (await AsyncStorage.getItem(SEEN_KEY)) === 'yes';
}
export async function markSetupSeen() {
  await AsyncStorage.setItem(SEEN_KEY, 'yes');
}

// ---- The steps ----
// In this order. Bluetooth is optional (only for Bluetooth earphones).
// iPhone needs only the first two: it has no battery killers, lock-screen
// switches or Bluetooth permission, and CallKit rings on the lock screen itself.
const isIOS = Platform.OS === 'ios';
export type StepId = 'notifications' | 'camera' | 'bluetooth' | 'battery' | 'lockscreen' | 'fullscreen';
export const STEP_ORDER: StepId[] = isIOS
  ? ['notifications', 'camera']
  : ['notifications', 'camera', 'bluetooth', 'battery', 'lockscreen', 'fullscreen'];
export const OPTIONAL_STEPS: StepId[] = ['bluetooth'];

const P = PermissionsAndroid.PERMISSIONS;
const androidVersion = Platform.OS === 'android' ? Number(Platform.Version) : 0;
const bluetoothAsked = androidVersion >= 31; // Android 12+: "Nearby devices"

async function allowed(perms: (typeof P)[keyof typeof P][]) {
  for (const p of perms) if (!(await PermissionsAndroid.check(p))) return false;
  return true;
}

// Xiaomi/Redmi/POCO hide two switches in App info → "Other permissions" that are
// OFF by default: "Show on Lock screen" and "Open new windows while running in the
// background". Without them a locked phone shows only a small notification instead
// of our ringing screen (tested on a Redmi Note 11 Pro+, HyperOS 1.0, 2026-11-19).
// Android can't tell us if they're on, so the step counts as done only when the
// parent taps "I've done it" (confirmStep); the test call at the end shows if it worked.
// (The page opens one level up: the parent must tap "Other permissions" first.)
const LOCKSCREEN_KEY = 'homebridge.xiaomi_lockscreen_confirmed';
function isXiaomi() {
  const brand = `${Device.manufacturer ?? ''} ${Device.brand ?? ''}`.toLowerCase();
  return ['xiaomi', 'redmi', 'poco'].some((b) => brand.includes(b));
}
async function openXiaomiLockScreenSettings() {
  try {
    // Xiaomi's own "Other permissions" page for HomeBridge.
    await IntentLauncher.startActivityAsync('miui.intent.action.APP_PERM_EDITOR', {
      extra: { extra_pkgname: Application.applicationId },
    });
  } catch {
    Ring.openAppSettings(); // older/newer Xiaomi without that page: App info instead
  }
}

// Is this step already done on this phone?
export async function isStepDone(id: StepId): Promise<boolean> {
  try {
    if (isIOS) {
      if (id === 'notifications') return await areNotificationsOn();
      if (id === 'camera') return Ring.mediaPermission() === 'granted';
      return true; // Android-only steps
    }
    switch (id) {
      case 'notifications':
        return await areNotificationsOn();
      case 'camera':
        return await allowed([P.CAMERA, P.RECORD_AUDIO]);
      case 'bluetooth':
        return !bluetoothAsked || (await allowed([P.BLUETOOTH_CONNECT]));
      case 'battery':
        return await isBatteryDone(); // only asked on OnePlus/Oppo/Xiaomi/Vivo/Samsung… (they freeze apps)
      case 'lockscreen':
        return !isXiaomi() || (await AsyncStorage.getItem(LOCKSCREEN_KEY)) === 'yes';
      case 'fullscreen':
        return await canRingFullScreen(); // Android 14+ only, and only if switched off
    }
  } catch {
    return true; // can't tell: don't nag
  }
}

// The steps this phone still needs, in order.
export async function stepsNeeded(): Promise<StepId[]> {
  const left: StepId[] = [];
  for (const id of STEP_ORDER) if (!(await isStepDone(id))) left.push(id);
  return left;
}

// Something that stops calls from ringing is still off? (Bluetooth doesn't count.)
export async function callsMayNotRing() {
  const left = await stepsNeeded();
  return left.some((id) => !OPTIONAL_STEPS.includes(id));
}

// The button of each step: Android's own pop-up, or the right settings page
// when Android won't show the pop-up any more ("Don't ask again" earlier).
export async function doStep(id: StepId) {
  if (isIOS) {
    if (id === 'notifications') return openNotificationSettings();
    // iPhone asks only once; after "Don't Allow" it must be switched on in Settings.
    if (id === 'camera' && !(await Ring.requestMedia())) await Linking.openSettings();
    return; // Android-only steps
  }
  switch (id) {
    case 'notifications':
      return openNotificationSettings(); // pop-up, or the notification settings page
    case 'camera': {
      const r = await PermissionsAndroid.requestMultiple([P.CAMERA, P.RECORD_AUDIO]);
      if (Object.values(r).includes(PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN)) await Linking.openSettings();
      return;
    }
    case 'bluetooth': {
      if (!bluetoothAsked) return;
      const r = await PermissionsAndroid.request(P.BLUETOOTH_CONNECT);
      if (r === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) await Linking.openSettings();
      return;
    }
    case 'battery':
      return openBatterySettings(); // the app's settings page (no pop-up on these brands)
    case 'lockscreen':
      return openXiaomiLockScreenSettings();
    case 'fullscreen':
      return openFullScreenSettings();
  }
}

// "I've done it" on a step Android can't check by itself.
export async function confirmStep(id: StepId) {
  if (id === 'lockscreen') await AsyncStorage.setItem(LOCKSCREEN_KEY, 'yes');
}

// Where the battery switch is on this phone's brand (shown on the battery step).
export function batteryHint() {
  const brand = (Device.manufacturer ?? '').toLowerCase();
  if (brand.includes('xiaomi') || brand.includes('redmi') || brand.includes('poco'))
    return 'Tap "Battery saver" and choose "No restrictions".';
  if (brand.includes('vivo') || brand.includes('iqoo'))
    // Newer vivo (tested: I2018, Android 13) shows Unrestricted/Optimized/Restricted;
    // older Funtouch versions have the "high background power" switch.
    return 'Tap "Battery" and choose "Unrestricted" (on some phones: switch on "Allow high background power usage").';
  if (brand.includes('samsung')) return 'Tap "Battery" and choose "Unrestricted".';
  if (brand.includes('huawei') || brand.includes('honor'))
    return 'Tap "Battery" (or "App launch") and choose "Manage manually", then switch everything on.';
  // OnePlus, Oppo, Realme and others
  return 'Tap "Battery" (or "Battery usage") and switch on "Allow background activity".';
}

// ---- Test call (rings through the server, exactly like a real call) ----
// Returns an error message, or null when the server is sending it.
export async function startTestCall(): Promise<string | null> {
  let token: string;
  try {
    token = await getToken(getMessaging());
  } catch {
    return 'This phone could not connect for calls. Check the internet and try again.';
  }
  const { error } = await supabase.rpc('parent_start_test_call', { p_token: token });
  return error ? error.message : null;
}

// The setup screen listens here; the app's Answer handling (_layout.tsx) calls testAnswered.
let testListener: (() => void) | null = null;
export function onTestAnswered(handler: (() => void) | null) {
  testListener = handler;
}
// Returns false when the setup screen isn't open (then the app opens it).
export function testAnswered(callId: string) {
  Ring.cancelIncoming(callId);
  supabase.rpc('parent_answer_test_call', { p_test_id: callId.replace(/^test-/, '') }).then(
    () => {},
    () => {},
  );
  if (!testListener) return false;
  testListener();
  return true;
}

// After the test, let the phone go back behind the lock screen.
export function leaveLockScreen() {
  Ring.leaveLockScreen();
}
