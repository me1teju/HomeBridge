// Phones only: incoming calls ring like a normal phone call.
//  • Firebase push "incoming_call" → Android's own incoming-call screen
//    (react-native-callkeep), even when the app is closed or the phone is locked.
//  • Answer → Android's call screen closes at once and the app's own call
//    screen runs the call (camera, sound).  Decline → tell the server.
//  • Push "call_update" (answered elsewhere, missed, hung up) → stop ringing.
// The call id from the server is used as CallKeep's call id.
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
import * as IntentLauncher from 'expo-intent-launcher';
import { AppState } from 'react-native';
import RNCallKeep from 'react-native-callkeep';
import { supabase } from './supabase';

// The shape of a push message (taken from Firebase's own onMessage).
type RemoteMessage = Parameters<Parameters<typeof onMessage>[1]>[0];

const ANSWERED_KEY = 'homebridge.answered_call';
let isSetUp = false;
const answeredCalls = new Set<string>(); // calls answered on this phone (never 'declined')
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

export const CALLS_SUPPORTED = true;

// Prepare Android's call screen. (Shows a one-time "allow calls" prompt when the app is open.)
export async function setupCalls() {
  if (isSetUp) return;
  isSetUp = true;
  try {
    await RNCallKeep.setup({
      ios: { appName: 'HomeBridge' },
      android: {
        alertTitle: 'Allow HomeBridge calls',
        alertDescription: 'So your phone can ring when your child calls from the college kiosk.',
        cancelButton: 'Not now',
        okButton: 'Allow',
        additionalPermissions: [],
        selfManaged: false,
        foregroundService: {
          channelId: 'com.homebridge.parent.calls',
          channelName: 'HomeBridge calls',
          notificationTitle: 'HomeBridge call in progress',
        },
      },
    });
    RNCallKeep.setAvailable(true);
  } catch (e) {
    console.warn('CallKeep setup failed', e);
  }

  // Answer: remember it (the app may be starting up), bring the app to the front.
  RNCallKeep.addEventListener('answerCall', async ({ callUUID }) => {
    // Android sometimes reports the same Answer twice: open the call only once.
    if (await isInCall(callUUID)) {
      RNCallKeep.reportEndCallWithUUID(callUUID, 4);
      return;
    }
    answeredCalls.add(callUUID);
    await setInCall(callUUID, true);
    // Android's call screen is only for ringing. Once answered, close it at
    // once ("answered elsewhere" = no missed-call entry) so it doesn't take
    // over the screen, camera and sound; the app's own call screen runs the call.
    RNCallKeep.reportEndCallWithUUID(callUUID, 4);
    keepAppInFront();
    // App's screens already running: open the call screen now. Otherwise save
    // it, so the call screen opens once the app has started.
    if (onAnswered) onAnswered(callUUID);
    else await AsyncStorage.setItem(ANSWERED_KEY, callUUID);
  });

  // Decline (or hang up from the system screen): tell the server, unless we answered it.
  RNCallKeep.addEventListener('endCall', async ({ callUUID }) => {
    const answered = await AsyncStorage.getItem(ANSWERED_KEY);
    if (answered === callUUID || answeredCalls.has(callUUID)) return; // an answered call ending, not a decline
    await supabase.rpc('parent_decline_call', { p_call_id: callUUID });
  });
}

// The app's own screens register here to open the call screen when answered.
export function whenAnswered(handler: (callId: string) => void) {
  onAnswered = handler;
}

// A call answered before the app's screens were ready (app was closed).
export async function takeAnsweredCall(): Promise<string | null> {
  const id = await AsyncStorage.getItem(ANSWERED_KEY);
  if (id) await AsyncStorage.removeItem(ANSWERED_KEY);
  return id;
}

// The call joined in the app. If Android is still ringing for it (answered from
// the app's green card), stop that ringing quietly.
export function markCallActive(callId: string) {
  answeredCalls.add(callId);
  setInCall(callId, true);
  RNCallKeep.reportEndCallWithUUID(callId, 4);
}

// Right after Answer, bring the app to the front (it may be closed, or behind
// Android's ringing screen). For a few seconds, keep checking.
const KEEP_IN_FRONT_MS = 6000;
let keepInFrontUntil = 0;
function keepAppInFront() {
  const alreadyRunning = Date.now() < keepInFrontUntil;
  keepInFrontUntil = Date.now() + KEEP_IN_FRONT_MS;
  RNCallKeep.backToForeground();
  if (alreadyRunning) return;
  const check = () => {
    if (Date.now() > keepInFrontUntil) return;
    if (AppState.currentState !== 'active') RNCallKeep.backToForeground();
    setTimeout(check, 500);
  };
  setTimeout(check, 500);
}
export function endCallScreen(callId: string) {
  RNCallKeep.endCall(callId);
  setInCall(callId, false); // hung up: a new invite to this call may ring again
  // Also forget that we answered it, so Decline on a re-invite to this same
  // conference is sent to the server again (it used to be swallowed).
  answeredCalls.delete(callId);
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

// Every push message (app open, in the background, or closed) comes here.
export async function handlePush(msg: RemoteMessage) {
  const d = (msg.data ?? {}) as Record<string, string>;
  if (d.type === 'incoming_call' && d.call_id) {
    // The same "ringing" message delivered again for a call we already answered:
    // don't ring again.
    if (await isInCall(d.call_id)) return;
    await setupCalls();
    RNCallKeep.displayIncomingCall(
      d.call_id,
      'HomeBridge',
      `${d.student_name ?? 'Your child'} (${d.call_type === 'video' ? 'video' : 'audio'} call)`,
      'generic',
      d.call_type === 'video',
    );
  }
  if (d.type === 'call_update' && d.call_id && d.status !== 'connected') {
    // Missed / declined / hung up before answering: stop the ringing (6 = missed).
    RNCallKeep.reportEndCallWithUUID(d.call_id, 6);
  }
}

// The in-app banner registers here to hear about alerts that arrive while the app is open.
export type Alert = { title: string; body: string };
let alertListener: ((a: Alert) => void) | null = null;
export function onAlertWhileOpen(handler: (a: Alert) => void) {
  alertListener = handler;
}

// Tapping a "missed call" or "low balance" alert opens the Notifications screen,
// whether the app was in the background or fully closed.
let alertTapSetUp = false;
export async function whenAlertTapped(handler: () => void) {
  if (alertTapSetUp) return;
  alertTapSetUp = true;
  const isAlert = (msg: RemoteMessage | null) =>
    !!msg && (msg.data?.type === 'missed_call' || msg.data?.type === 'low_balance');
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
const OVERLAY_KEY = 'homebridge.overlay_done';

// Is "HomeBridge" switched on under Settings → Calling accounts?
export async function isCallingAccountOn() {
  try {
    return await RNCallKeep.checkPhoneAccountEnabled();
  } catch {
    return true; // can't tell: don't nag
  }
}
export async function openCallingAccounts() {
  try {
    await IntentLauncher.startActivityAsync('android.telecom.action.CHANGE_PHONE_ACCOUNTS');
  } catch {
    await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.SETTINGS);
  }
}

// Are notifications allowed for HomeBridge? (Needed for missed-call and low-balance alerts.)
export async function areNotificationsOn() {
  try {
    const status = await hasPermission(getMessaging());
    return status === 1 || status === 2; // AUTHORIZED or PROVISIONAL
  } catch {
    return true;
  }
}
export async function openNotificationSettings() {
  await requestPermission(getMessaging()); // shows Android's "Allow notifications?" if it still can
  if (!(await areNotificationsOn())) {
    await IntentLauncher.startActivityAsync('android.settings.APP_NOTIFICATION_SETTINGS', {
      extra: { 'android.provider.extra.APP_PACKAGE': 'com.homebridge.parent' },
    });
  }
}

// "Display over other apps": lets Answer open HomeBridge by itself.
// (Android doesn't let us check this one, so we remember that it was done.)
export async function isOverlayDone() {
  return (await AsyncStorage.getItem(OVERLAY_KEY)) === 'yes';
}
export async function openOverlaySettings() {
  await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.MANAGE_OVERLAY_PERMISSION, {
    data: 'package:com.homebridge.parent',
  });
  await AsyncStorage.setItem(OVERLAY_KEY, 'yes');
}

// Save this phone's push address so the server can reach it.
export async function registerForPush() {
  try {
    const m = getMessaging();
    await requestPermission(m);
    const token = await getToken(m);
    await supabase.rpc('parent_set_push_token', { p_token: token });
    onTokenRefresh(m, (t: string) => supabase.rpc('parent_set_push_token', { p_token: t }));
    // Pushes while the app is open. Android doesn't show alerts itself then,
    // so missed-call / low-balance alerts go to the in-app banner.
    onMessage(m, async (msg) => {
      await handlePush(msg);
      const type = msg.data?.type;
      if ((type === 'missed_call' || type === 'low_balance') && msg.notification?.title) {
        alertListener?.({ title: msg.notification.title, body: msg.notification.body ?? '' });
      }
    });
  } catch (e) {
    console.warn('Push registration failed', e);
  }
}
