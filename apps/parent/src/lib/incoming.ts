// Browser / Expo Go version: no ringing (that needs the phone build).
// The phone version is incoming.native.ts.
export const CALLS_SUPPORTED = false;
export async function setupCalls() {}
export function whenAnswered(_handler: (callId: string) => void) {}
export async function takeAnsweredCall(): Promise<string | null> {
  return null;
}
const answered = new Set<string>();
export function markCallActive(callId: string) {
  answered.add(callId);
}
export function answeredHere(callId: string) {
  return answered.has(callId);
}
export function endCallScreen(_callId: string) {}
export function whenHungUpOutside(_handler: ((callId: string) => void) | null) {}
let openCallScreen: string | null = null;
export function setCallScreenOpen(callId: string | null) {
  openCallScreen = callId;
}
export function isCallScreenOpen(callId: string) {
  return openCallScreen === callId;
}
export async function handlePush(_msg: unknown) {}
export function leaveLockScreen() {}
export async function forgetThisPhone() {}
export async function whenAlertTapped(_handler: () => void) {}
export type Alert = { title: string; body: string };
export function onAlertWhileOpen(_handler: (a: Alert) => void) {}
export async function registerForPush() {}
export async function sendDecline(_callId: string) {}
export function isTestCall(callId: string) {
  return callId.startsWith('test-');
}
export async function canRingFullScreen() {
  return true;
}
export async function openFullScreenSettings() {}
export async function isBatteryDone() {
  return true;
}
export async function openBatterySettings() {}
export function batteryApplies() {
  return false;
}
export async function areNotificationsOn() {
  return true;
}
export async function askNotifications() {}
export async function openNotificationSettings() {}
