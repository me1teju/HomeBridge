// Phones only: incoming calls ring with HomeBridge's OWN ringing ("self-managed"),
// not through Android's phone system (whose spam filter blocked our calls).
//  • Firebase push "incoming_call" → our ringing notification (ringtone, Answer /
//    Decline), or our full-screen ringing screen on a locked/idle phone. Works
//    when the app is closed. (Android part: modules/call-ring.)
//  • Answer → the app opens and its own call screen joins the call.
//  • Decline → the server is told (modules/call-ring → "HomeBridgeDecline" in index.ts).
//  • Push "call_update" (missed, hung up before answering) → stop ringing.
// The functions below keep the same names the screens used with the old ringing
// (CallKeep, replaced 2026-11-17), so the screens didn't change.
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  getInitialNotification,
  getMessaging,
  getToken,
  hasPermission,
  onMessage,
  onNotificationOpenedApp,
  onTokenRefresh,
  requestPermission,
} from '@react-native-firebase/messaging';
import * as Application from 'expo-application';
import * as Device from 'expo-device';
import * as IntentLauncher from 'expo-intent-launcher';
import { Linking, PermissionsAndroid, Platform } from 'react-native';
import * as Ring from '../../modules/call-ring';
import { api } from './api';

// The shape of a push message (taken from Firebase's own onMessage).
type RemoteMessage = Parameters<Parameters<typeof onMessage>[1]>[0];

const ANSWERED_KEY = 'homebridge.answered_call';
let isSetUp = false;
let onAnswered: ((callId: string) => void) | null = null;

// ---- "I'm already in this call" ----
// While this phone is in a call, a repeated "ringing" message or a repeated
// Answer for that same call is ignored (it used to make the call come again).
// Saved on the phone too, because the ringing part can run while the app is
// closed. Cleared when the parent hangs up, so a re-invite to the same
// conference still rings. Entries older than 2 hours are ignored.
const IN_CALL_KEY = 'homebridge.in_call';
const IN_CALL_MAX_MS = 2 * 3600 * 1000;
const inCall = new Set<string>();

async function readInCall(): Promise<Record<string, number>> {
  try {
    return JSON.parse((await AsyncStorage.getItem(IN_CALL_KEY)) ?? '{}');
  } catch {
    return {};
  }
}
async function setInCall(callId: string, on: boolean) {
  if (on) inCall.add(callId);
  else inCall.delete(callId);
  try {
    const all = await readInCall();
    if (on) all[callId] = Date.now();
    else delete all[callId];
    for (const [id, at] of Object.entries(all)) if (Date.now() - at > IN_CALL_MAX_MS) delete all[id];
    await AsyncStorage.setItem(IN_CALL_KEY, JSON.stringify(all));
  } catch {}
}
async function isInCall(callId: string) {
  if (inCall.has(callId)) return true;
  const at = (await readInCall())[callId];
  return !!at && Date.now() - at < IN_CALL_MAX_MS;
}

// In this call on this phone right now? (So the home screen doesn't offer it again.)
export function answeredHere(callId: string) {
  return inCall.has(callId);
}

export const CALLS_SUPPORTED = Ring.available;

// Answer tapped while the app is running → open the call screen.
// Also sends a Decline that couldn't be sent earlier.
export async function setupCalls() {
  if (isSetUp) return;
  isSetUp = true;
  Ring.onAnswer(async (callId) => {
    Ring.takePendingAnswer(); // handled here, so the app's start-up doesn't open it again
    // Android sometimes reports the same Answer twice: open the call only once.
    // iPhone: only a call joined in THIS run of the app counts. The note saved on the
    // phone outlives a swipe-away (the app is killed before it can clear it), and it
    // made the Answer to being added back to that same call do nothing (2026-12-15).
    const already = Platform.OS === 'ios' ? inCall.has(callId) : await isInCall(callId);
    // (2026-12-06: Answer from the notification sometimes didn't open the call; these lines
    //  show where it stops, in `adb logcat | grep HB-answer`.)
    console.log('HB-answer event', callId, 'alreadyInCall', already, 'screensReady', !!onAnswered);
    if (already) return;
    if (onAnswered) onAnswered(callId);
    else await AsyncStorage.setItem(ANSWERED_KEY, callId);
  });
  // iPhone: Decline / hang-up on Apple's call screen (Android declines through index.ts).
  Ring.onDecline((callId) => {
    Ring.takePendingDecline(); // handled here
    sendDecline(callId).catch(() => {});
  });
  Ring.onHangUp((callId) => onHungUp?.(callId));
  // iPhone: a call rang while the parent was on another call (noticed by the
  // native part, see CallRingManager.swift): tell the kiosk, like on Android.
  Ring.onBusy(() => reportPendingBusy());
  reportPendingBusy().catch(() => {}); // not awaited: never delays opening an answered call
  const declined = Ring.takePendingDecline();
  if (declined) await sendDecline(declined);
}

async function reportPendingBusy() {
  for (const callId of Ring.takePendingBusy()) await reportOnOtherCall(callId);
}

// Tell the server "this parent is on another call" (the kiosk shows it). Only
// counts while the call is still ringing, so a late report does nothing.
async function reportOnOtherCall(callId: string) {
  try {
    const { error } = await api.parent.onOtherCall(callId);
    if (error) console.warn('on-other-call report failed', error.message);
  } catch (e) {
    console.warn('on-other-call report failed', e);
  }
}

// iPhone: the call screen registers here, so hanging up on Apple's call screen
// (e.g. on the lock screen) ends the call in the app too.
let onHungUp: ((callId: string) => void) | null = null;
export function whenHungUpOutside(handler: ((callId: string) => void) | null) {
  onHungUp = handler;
}

// A test call from the "Get ready for calls" setup (server push with call_id "test-<id>").
export function isTestCall(callId: string) {
  return callId.startsWith('test-');
}

// Tell the server "declined" (used by the Decline button, see index.ts).
export async function sendDecline(callId: string) {
  Ring.cancelIncoming(callId);
  if (isTestCall(callId)) return; // a declined test call: just stop ringing
  await api.parent.decline(callId);
}

// The app's own screens register here to open the call screen when answered.
export function whenAnswered(handler: (callId: string) => void) {
  onAnswered = handler;
}

// A call answered before the app's screens were ready (app was closed).
export async function takeAnsweredCall(): Promise<string | null> {
  const fromRing = Ring.takePendingAnswer();
  const saved = await AsyncStorage.getItem(ANSWERED_KEY);
  if (saved) await AsyncStorage.removeItem(ANSWERED_KEY);
  console.log('HB-answer at start-up: from ringing', fromRing, 'saved', saved);
  return fromRing ?? saved;
}

// The call joined in the app: stop any ringing for it.
export function markCallActive(callId: string) {
  setInCall(callId, true);
  Ring.cancelIncoming(callId);
}

// Call over on this phone.
export function endCallScreen(callId: string) {
  Ring.cancelIncoming(callId);
  Ring.endCall(callId); // iPhone: close Apple's call too (Android: nothing)
  Ring.leaveLockScreen(); // the app goes back behind the lock screen
  setInCall(callId, false); // hung up: a new invite to this call may ring again
  AsyncStorage.getItem(ANSWERED_KEY)
    .then((id) => (id === callId ? AsyncStorage.removeItem(ANSWERED_KEY) : undefined))
    .catch(() => {});
}

// Which call screen is open right now (null = none). The app uses this so a
// second Answer for an open call doesn't open a second screen, while an Answer
// to a re-invite (after hanging up) still opens one.
let openCallScreen: string | null = null;
export function setCallScreenOpen(callId: string | null) {
  openCallScreen = callId;
}
export function isCallScreenOpen(callId: string) {
  return openCallScreen === callId;
}

// The app shows over the lock screen only while a call screen is open (set by Answer).
// Every other way out of a call clears it (security audit 2026-12-06: after Answer on a
// locked phone the home screen could stay usable without unlocking).
export function leaveLockScreen() {
  Ring.leaveLockScreen();
}

// Logout: this phone stops getting this parent's calls (security audit 2026-12-06).
// The server forgets the address only if it is still THIS phone's (after logging in
// on another phone, the new phone's address must stay). Best effort: offline is fine,
// a later login by anyone on this phone takes the address over anyway.
export async function forgetThisPhone() {
  try {
    const token = await getToken(getMessaging());
    if (token) await api.parent.clearPushToken(token);
  } catch (e) {
    console.warn('forget push address failed', e);
  }
  Ring.takePendingAnswer();
  await AsyncStorage.removeItem(ANSWERED_KEY).catch(() => {});
  Ring.leaveLockScreen();
}

// Every push message (app open, in the background, or closed) comes here.
export async function handlePush(msg: RemoteMessage) {
  const d = (msg.data ?? {}) as Record<string, string>;
  if (d.type === 'incoming_call' && d.call_id) {
    // Nobody is logged in on this phone: don't ring (an old address could still be on the
    // server, e.g. logged out while offline).
    const session = await api.auth.getSession().catch(() => null);
    if (!session) return;
    // The same "ringing" message delivered again for a call we're already in: don't ring.
    if (await isInCall(d.call_id)) return;
    // Already on a phone or WhatsApp call: the ringing is quiet (call-waiting
    // beeps, see Ringer.kt), and the kiosk is told "on another call".
    const onOtherCall = Ring.isOnOtherCall();
    try {
      Ring.showIncoming(d.call_id, d.student_name ?? 'Your child', d.call_type === 'video');
    } catch (e) {
      // Build 3b5badf4: Android refuses the quiet "on another call" notification
      // (fixed in the next build). Still tell the kiosk below.
      console.warn('ringing failed', e);
    }
    if (onOtherCall && !isTestCall(d.call_id)) {
      // Awaited (after the ringing is already showing), so a closed app doesn't
      // stop before the message is sent.
      await reportOnOtherCall(d.call_id);
    }
  }
  if (d.type === 'call_update' && d.call_id && d.status !== 'connected') {
    // Missed / declined / hung up before answering: stop the ringing.
    Ring.cancelIncoming(d.call_id);
  }
}

// The in-app banner registers here to hear about alerts that arrive while the app is open.
export type Alert = { title: string; body: string };
let alertListener: ((a: Alert) => void) | null = null;
export function onAlertWhileOpen(handler: (a: Alert) => void) {
  alertListener = handler;
}

// Tapping a "missed call" alert opens the Notifications screen,
// whether the app was in the background or fully closed.
let alertTapSetUp = false;
export async function whenAlertTapped(handler: () => void) {
  if (alertTapSetUp) return;
  alertTapSetUp = true;
  const isAlert = (msg: RemoteMessage | null) =>
    !!msg && msg.data?.type === 'missed_call';
  try {
    const m = getMessaging();
    onNotificationOpenedApp(m, (msg) => {
      if (isAlert(msg)) handler();
    });
    if (isAlert(await getInitialNotification(m))) handler(); // app was closed
  } catch (e) {
    console.warn('Alert tap setup failed', e);
  }
}

// ---- One-time phone setup (shown on the home screen until done) ----
const BATTERY_KEY = 'homebridge.battery_done';

// Android 14+: may the ringing screen open over the lock screen?
export async function canRingFullScreen() {
  return Ring.canUseFullScreen();
}
export async function openFullScreenSettings() {
  Ring.openFullScreenSettings();
}

// OnePlus/Oppo/Xiaomi/Vivo… freeze apps in the background, so calls ring late.
// Only asked on those brands. (Android can't tell us every brand's own battery
// switch, so we also remember that the parent opened the setting.)
// Samsung is added here in JS (2026-11-19, no new build needed): it puts apps that
// aren't opened for a few days into "Sleeping apps", and parents rarely open HomeBridge.
function isSamsung() {
  return `${Device.manufacturer ?? ''} ${Device.brand ?? ''}`.toLowerCase().includes('samsung');
}
// Is this a brand that freezes apps (so the battery step is shown at all)?
export function batteryApplies() {
  return Ring.isStrictBatteryBrand() || isSamsung();
}
export async function isBatteryDone() {
  const strict = Ring.isStrictBatteryBrand() || isSamsung();
  if (!strict || Ring.isBatteryUnrestricted()) return true;
  return (await AsyncStorage.getItem(BATTERY_KEY)) === 'yes';
}
export async function openBatterySettings() {
  Ring.openAppSettings();
  await AsyncStorage.setItem(BATTERY_KEY, 'yes');
}

// Are notifications allowed for HomeBridge? (Needed for ringing and missed-call alerts.)
export async function areNotificationsOn() {
  try {
    const status = await hasPermission(getMessaging());
    return status === 1 || status === 2; // AUTHORIZED or PROVISIONAL
  } catch {
    return true;
  }
}
// Only the phone's "Allow notifications?" pop-up (nothing happens if it won't ask any more).
// On Android, Firebase's requestPermission shows nothing (it just answers "allowed"),
// so Android 13+ asks with Android's own pop-up (found on a Motorola, 2026-12-07).
// Older Android has notifications on unless switched off in settings.
export async function askNotifications() {
  try {
    if (Platform.OS === 'android') {
      if (Number(Platform.Version) >= 33) {
        await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
      }
      return;
    }
    await requestPermission(getMessaging());
  } catch {}
}
export async function openNotificationSettings() {
  await askNotifications(); // shows Android's "Allow notifications?" if it still can
  if (Platform.OS === 'ios') {
    // iPhone asks only once; after that, HomeBridge's page in the Settings app.
    if (!(await areNotificationsOn())) await Linking.openSettings();
    return;
  }
  if (!(await areNotificationsOn())) {
    await IntentLauncher.startActivityAsync('android.settings.APP_NOTIFICATION_SETTINGS', {
      extra: { 'android.provider.extra.APP_PACKAGE': Application.applicationId },
    });
  }
}

// The push listeners of the last login: removed before new ones are added, or
// every login would add another set and each push would be handled twice.
let stopListening: (() => void)[] = [];

// Save this phone's push address so the server can reach it.
export async function registerForPush() {
  try {
    const m = getMessaging();
    await requestPermission(m);
    const token = await getToken(m);
    stopListening.forEach((stop) => stop());
    stopListening = [];
    if (Platform.OS === 'ios') {
      // iPhone rings through Apple's VoIP push: save its VoIP address together
      // with the Firebase one (the server uses it only while both still match).
      let fcm = token;
      const save = (voip: string | null) => api.parent.setPushToken(fcm, voip);
      await save(Ring.voipToken());
      Ring.onVoipToken((voip) => save(voip || null));
      stopListening.push(
        onTokenRefresh(m, (t: string) => {
          fcm = t;
          return save(Ring.voipToken());
        }),
      );
    } else {
      await api.parent.setPushToken(token);
      stopListening.push(onTokenRefresh(m, (t: string) => api.parent.setPushToken(t)));
    }
    // Pushes while the app is open. Android doesn't show alerts itself then,
    // so missed-call alerts go to the in-app banner. (No token alerts to parents.)
    stopListening.push(
      onMessage(m, async (msg) => {
        await handlePush(msg);
        const type = msg.data?.type;
        if (type === 'missed_call' && msg.notification?.title) {
          alertListener?.({ title: msg.notification.title, body: msg.notification.body ?? '' });
        }
      }),
    );
  } catch (e) {
    console.warn('Push registration failed', e);
  }
}
