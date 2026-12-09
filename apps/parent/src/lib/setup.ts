// Browser / Expo Go version: nothing to set up (calls only ring in the phone build).
// The phone version is setup.native.ts.
import type { StringKey } from './strings';
export const SETUP_SUPPORTED = false;
export async function setupSeen() {
  return true;
}
export async function markSetupSeen() {}
export type StepId = 'permissions' | 'battery' | 'autostart' | 'lockscreen' | 'fullscreen';
export const STEP_ORDER: StepId[] = ['permissions', 'battery', 'autostart', 'lockscreen', 'fullscreen'];
export type PermissionId = 'notifications' | 'camera' | 'bluetooth';
export const PERMISSIONS: PermissionId[] = ['notifications', 'camera'];
export async function isPermissionOn(_id: PermissionId) {
  return true;
}
export async function isStepDone(_id: StepId) {
  return true;
}
export async function stepsNeeded(): Promise<StepId[]> {
  return [];
}
export async function callsMayNotRing() {
  return false;
}
export async function doStep(_id: StepId, _again = false) {}
export type CheckId = PermissionId | 'battery' | 'autostart' | 'lockscreen' | 'fullscreen';
export type Check = { id: CheckId; on: boolean };
export async function callChecks(): Promise<Check[]> {
  return [];
}
export async function turnOn(_id: CheckId) {}
export async function confirmStep(_id: StepId) {}
export function batteryHint(): StringKey {
  return 'setup.batteryOther';
}
export function fullScreenHint(): StringKey {
  return 'setup.fullText';
}
export async function startTestCall(): Promise<string | null> {
  return 'setup.phoneOnly';
}
export function onTestAnswered(_handler: (() => void) | null) {}
export function testAnswered(_callId: string) {
  return false;
}
export function leaveLockScreen() {}
