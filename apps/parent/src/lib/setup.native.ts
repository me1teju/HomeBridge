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
  askNotifications,
  batteryApplies,
  canRingFullScreen,
  isBatteryDone,
  openBatterySettings,
  openFullScreenSettings,
  openNotificationSettings,
} from './incoming';
import type { StringKey } from './strings';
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
// In this order. "permissions" is one page for everything the phone can ask with
// its own pop-ups (notifications, camera + microphone, Bluetooth earphones): one
// tap shows them one after another (2026-12-06, so parents see fewer pages).
// The rest need a settings page each.
// iPhone needs only "permissions": it has no battery killers, lock-screen
// switches or Bluetooth permission, and CallKit rings on the lock screen itself.
const isIOS = Platform.OS === 'ios';
export type StepId = 'permissions' | 'battery' | 'autostart' | 'lockscreen' | 'fullscreen';
export const STEP_ORDER: StepId[] = isIOS
  ? ['permissions']
  : ['permissions', 'battery', 'autostart', 'lockscreen', 'fullscreen'];

const P = PermissionsAndroid.PERMISSIONS;
const androidVersion = Platform.OS === 'android' ? Number(Platform.Version) : 0;
const bluetoothAsked = androidVersion >= 31; // Android 12+: "Nearby devices"

async function allowed(perms: (typeof P)[keyof typeof P][]) {
  for (const p of perms) if (!(await PermissionsAndroid.check(p))) return false;
  return true;
}

// ---- The pop-up permissions (all on the "permissions" page) ----
// Bluetooth ("Nearby devices", Android 12+) is optional: only for Bluetooth
// earphones. It is asked once; saying no doesn't keep the page open.
export type PermissionId = 'notifications' | 'camera' | 'bluetooth';
export const PERMISSIONS: PermissionId[] =
  !isIOS && bluetoothAsked ? ['notifications', 'camera', 'bluetooth'] : ['notifications', 'camera'];
const BLUETOOTH_ASKED_KEY = 'homebridge.bluetooth_asked';

export async function isPermissionOn(id: PermissionId): Promise<boolean> {
  try {
    if (id === 'notifications') return await areNotificationsOn();
    if (id === 'camera') return isIOS ? Ring.mediaPermission() === 'granted' : await allowed([P.CAMERA, P.RECORD_AUDIO]);
    return isIOS || !bluetoothAsked || (await allowed([P.BLUETOOTH_CONNECT]));
  } catch {
    return true; // can't tell: don't nag
  }
}

// Notifications + camera/microphone: without them calls can't ring or work.
async function neededPermissionsOn() {
  return (await isPermissionOn('notifications')) && (await isPermissionOn('camera'));
}

// The "Allow" button: the phone's own pop-ups, one after another, for whatever
// is still off. `again` = the parent already tapped once and something is still
// off: then, if the pop-ups didn't fix it (the phone stops asking after
// "Don't allow" twice), open the settings page where it can be switched on.
async function askPermissions(again: boolean) {
  let blocked = false; // Android said it won't show the pop-up any more
  if (!(await isPermissionOn('notifications'))) await askNotifications();
  if (!(await isPermissionOn('camera'))) {
    if (isIOS) await Ring.requestMedia();
    else {
      const r = await PermissionsAndroid.requestMultiple([P.CAMERA, P.RECORD_AUDIO]);
      blocked = Object.values(r).includes(PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN);
    }
  }
  if (PERMISSIONS.includes('bluetooth') && !(await isPermissionOn('bluetooth'))) {
    await PermissionsAndroid.request(P.BLUETOOTH_CONNECT);
  }
  await AsyncStorage.setItem(BLUETOOTH_ASKED_KEY, 'yes');

  if ((await neededPermissionsOn()) || (!again && !blocked)) return;
  if (!(await isPermissionOn('notifications'))) return openNotificationSettings();
  return Linking.openSettings(); // App info: "Permissions" → Camera, Microphone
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

// Xiaomi/Redmi/POCO also keep apps from starting after a phone restart unless
// "Autostart" ("Background autostart") is on for them: after a restart, calls
// didn't ring at all, not even the missed-call alert, until the parent opened the
// app (pitch test P12, Xiaomi 11i, 2026-12-08: with Autostart on it rang in 3 s).
// Off by default; Android can't tell us, so "I've done it" confirms it.
const AUTOSTART_KEY = 'homebridge.xiaomi_autostart_confirmed';
async function openXiaomiAutostartSettings() {
  try {
    // Xiaomi's "Background autostart" list (Security app).
    await IntentLauncher.startActivityAsync('android.intent.action.MAIN', {
      packageName: 'com.miui.securitycenter',
      className: 'com.miui.permcenter.autostart.AutoStartManagementActivity',
    });
  } catch {
    try {
      await IntentLauncher.startActivityAsync('miui.intent.action.OP_AUTO_START');
    } catch {
      Ring.openAppSettings(); // no such page on this version: App info instead
    }
  }
}

// Is this step already done on this phone?
export async function isStepDone(id: StepId): Promise<boolean> {
  try {
    if (id === 'permissions') {
      if (!(await neededPermissionsOn())) return false;
      // Bluetooth: done once it's on or the parent has been asked.
      return (await isPermissionOn('bluetooth')) || (await AsyncStorage.getItem(BLUETOOTH_ASKED_KEY)) === 'yes';
    }
    if (isIOS) return true; // Android-only steps
    switch (id) {
      case 'battery':
        return await isBatteryDone(); // only asked on OnePlus/Oppo/Xiaomi/Vivo/Samsung… (they freeze apps)
      case 'autostart':
        return !isXiaomi() || (await AsyncStorage.getItem(AUTOSTART_KEY)) === 'yes';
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
  if (!(await neededPermissionsOn())) return true;
  const left = await stepsNeeded();
  return left.some((id) => id !== 'permissions');
}

// The button of each step: the phone's own pop-ups, or the right settings page.
// `again` = the parent tapped it before and the step is still not done.
export async function doStep(id: StepId, again = false) {
  if (id === 'permissions') return askPermissions(again);
  if (isIOS) return; // Android-only steps
  switch (id) {
    case 'battery':
      return openBatterySettings(); // the app's settings page (no pop-up on these brands)
    case 'autostart':
      return openXiaomiAutostartSettings();
    case 'lockscreen':
      return openXiaomiLockScreenSettings();
    case 'fullscreen':
      return openFullScreenSettings();
  }
}

// ---- "Call settings" screen (app/call-settings.tsx, owner 2026-12-07) ----
// Everything calls need on this phone, each On or Off, with a "Turn on" button.
// Only what applies to this phone is listed (e.g. battery only on brands that freeze apps).
export type CheckId = PermissionId | 'battery' | 'autostart' | 'lockscreen' | 'fullscreen';
export type Check = { id: CheckId; on: boolean };
const isPermission = (id: CheckId): id is PermissionId =>
  id === 'notifications' || id === 'camera' || id === 'bluetooth';

export async function callChecks(): Promise<Check[]> {
  const ids: CheckId[] = [...PERMISSIONS];
  if (!isIOS) {
    if (batteryApplies()) ids.push('battery');
    if (isXiaomi()) ids.push('autostart', 'lockscreen');
    if (androidVersion >= 34) ids.push('fullscreen'); // "full screen notifications" exists from Android 14
  }
  const list: Check[] = [];
  for (const id of ids) list.push({ id, on: isPermission(id) ? await isPermissionOn(id) : await isStepDone(id) });
  return list;
}

// "Turn on" for one line: the phone's own pop-up when it will still show one,
// otherwise the settings page where the parent can switch it on.
export async function turnOn(id: CheckId) {
  if (!isPermission(id)) return doStep(id);
  if (isIOS) {
    if (id === 'notifications') return openNotificationSettings();
    if (id === 'camera' && !(await Ring.requestMedia())) await Linking.openSettings();
    return;
  }
  const NEVER = PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN;
  if (id === 'notifications') {
    // Android 13+: pop-up; older Android (or "Don't ask again"): the notification settings page.
    const r = androidVersion >= 33 ? await PermissionsAndroid.request(P.POST_NOTIFICATIONS) : NEVER;
    if (r === NEVER) await openNotificationSettings();
    return;
  }
  if (id === 'camera') {
    const r = await PermissionsAndroid.requestMultiple([P.CAMERA, P.RECORD_AUDIO]);
    if (Object.values(r).includes(NEVER)) await Linking.openSettings();
    return;
  }
  const r = await PermissionsAndroid.request(P.BLUETOOTH_CONNECT);
  await AsyncStorage.setItem(BLUETOOTH_ASKED_KEY, 'yes');
  if (r === NEVER) await Linking.openSettings();
}

// "I've done it" on a step Android can't check by itself.
export async function confirmStep(id: StepId) {
  if (id === 'lockscreen') await AsyncStorage.setItem(LOCKSCREEN_KEY, 'yes');
  if (id === 'autostart') await AsyncStorage.setItem(AUTOSTART_KEY, 'yes');
}

// Where the battery switch is on this phone's brand (shown on the battery step;
// the text of each is in strings.ts).
export function batteryHint(): StringKey {
  const brand = (Device.manufacturer ?? '').toLowerCase();
  if (brand.includes('xiaomi') || brand.includes('redmi') || brand.includes('poco')) return 'setup.batteryXiaomi';
  if (brand.includes('vivo') || brand.includes('iqoo'))
    // Newer vivo (tested: I2018, Android 13) shows Unrestricted/Optimized/Restricted;
    // older Funtouch versions have the "high background power" switch.
    return 'setup.batteryVivo';
  if (brand.includes('samsung')) return 'setup.batterySamsung';
  if (brand.includes('huawei') || brand.includes('honor')) return 'setup.batteryHuawei';
  return 'setup.batteryOther'; // OnePlus, Oppo, Realme and others
}

// Where the "ring on the lock screen" (full screen) switch is: Samsung calls the
// page "Full screen alerts" with an "Allow permission" switch (pitch test P16).
export function fullScreenHint(): StringKey {
  const brand = (Device.manufacturer ?? '').toLowerCase();
  if (brand.includes('samsung')) return 'setup.fullTextSamsung';
  return 'setup.fullText';
}

// ---- Test call (rings through the server, exactly like a real call) ----
// Returns an error (a strings.ts key, or the server's own message), or null when the server is sending it.
export async function startTestCall(): Promise<string | null> {
  let token: string;
  try {
    token = await getToken(getMessaging());
  } catch {
    return 'setup.noConnect';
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
