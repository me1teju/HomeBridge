// Browser / Expo Go version: nothing to set up (calls only ring in the phone build).
// The phone version is setup.native.ts.
export const SETUP_SUPPORTED = false;
export async function setupSeen() {
  return true;
}
export async function markSetupSeen() {}
export type StepId = 'notifications' | 'camera' | 'bluetooth' | 'battery' | 'lockscreen' | 'fullscreen';
export const STEP_ORDER: StepId[] = ['notifications', 'camera', 'bluetooth', 'battery', 'lockscreen', 'fullscreen'];
export const OPTIONAL_STEPS: StepId[] = ['bluetooth'];
export async function isStepDone(_id: StepId) {
  return true;
}
export async function stepsNeeded(): Promise<StepId[]> {
  return [];
}
export async function callsMayNotRing() {
  return false;
}
export async function doStep(_id: StepId) {}
export async function confirmStep(_id: StepId) {}
export function batteryHint() {
  return '';
}
export async function startTestCall(): Promise<string | null> {
  return 'Test calls work in the phone app only.';
}
export function onTestAnswered(_handler: (() => void) | null) {}
export function testAnswered(_callId: string) {
  return false;
}
export function leaveLockScreen() {}
