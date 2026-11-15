// Phones only: incoming calls ring like a normal phone call.
//  • Firebase push "incoming_call" → Android's own incoming-call screen
//    (react-native-callkeep), even when the app is closed or the phone is locked.
//  • Answer → open the app on the call screen.  Decline → tell the server.
//  • Push "call_update" (answered elsewhere, missed, hung up) → stop ringing.
// The call id from the server is used as CallKeep's call id.
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  getMessaging,
  getToken,
  hasPermission,
  onMessage,
  onTokenRefresh,
  requestPermission,
} from '@react-native-firebase/messaging';
import * as IntentLauncher from 'expo-intent-launcher';
import RNCallKeep from 'react-native-callkeep';
import { supabase } from './supabase';

// The shape of a push message (taken from Firebase's own onMessage).
type RemoteMessage = Parameters<Parameters<typeof onMessage>[1]>[0];

const ANSWERED_KEY = 'homebridge.answered_call';
let isSetUp = false;
const answeredCalls = new Set<string>(); // calls answered on this phone (never 'declined')
let onAnswered: ((callId: string) => void) | null = null;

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
    answeredCalls.add(callUUID);
    await AsyncStorage.setItem(ANSWERED_KEY, callUUID);
    RNCallKeep.backToForeground();
    onAnswered?.(callUUID);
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

export function markCallActive(callId: string) {
  answeredCalls.add(callId);
  RNCallKeep.setCurrentCallActive(callId);
}
export function endCallScreen(callId: string) {
  RNCallKeep.endCall(callId);
}

// Every push message (app open, in the background, or closed) comes here.
export async function handlePush(msg: RemoteMessage) {
  const d = (msg.data ?? {}) as Record<string, string>;
  if (d.type === 'incoming_call' && d.call_id) {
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
    onMessage(m, handlePush); // pushes while the app is open
  } catch (e) {
    console.warn('Push registration failed', e);
  }
}
