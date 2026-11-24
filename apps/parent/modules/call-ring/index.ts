// HomeBridge's own ringing. Android: see android/.../Ringer.kt. iPhone: the ios/
// part (CallKit, coming next). In the browser or on an older build the native
// part is missing: then everything does nothing.
import { requireOptionalNativeModule } from 'expo';

type CallRingModule = {
  showIncoming(callId: string, name: string, video: boolean): void;
  cancelIncoming(callId: string): void;
  // Android (builds from 2026-11-24): phone already on a phone/WhatsApp call?
  isOnOtherCall?(): boolean;
  takePendingAnswer(): string | null;
  takePendingDecline(): string | null;
  leaveLockScreen(): void;
  canUseFullScreen(): boolean;
  openFullScreenSettings(): void;
  isStrictBatteryBrand(): boolean;
  isBatteryUnrestricted(): boolean;
  openAppSettings(): void;
  addListener(event: 'onAnswer', fn: (e: { callId: string }) => void): { remove(): void };
  // iPhone only (ios/ part):
  mediaPermission?(): 'granted' | 'denied' | 'undetermined';
  requestMedia?(): Promise<boolean>;
  endCall?(callId: string): void;
  voipToken?(): string | null;
  addListener(event: 'onDecline' | 'onHangUp', fn: (e: { callId: string }) => void): { remove(): void };
  addListener(event: 'onVoipToken', fn: (e: { token: string }) => void): { remove(): void };
};

const mod = requireOptionalNativeModule<CallRingModule>('CallRing');

export const available = !!mod;
export const showIncoming = (callId: string, name: string, video: boolean) => mod?.showIncoming(callId, name, video);
export const cancelIncoming = (callId: string) => mod?.cancelIncoming(callId);
// Already on a phone or WhatsApp call? (iPhone and older builds: false.)
export const isOnOtherCall = () => mod?.isOnOtherCall?.() ?? false;
export const takePendingAnswer = () => mod?.takePendingAnswer() ?? null;
export const takePendingDecline = () => mod?.takePendingDecline() ?? null;
export const leaveLockScreen = () => mod?.leaveLockScreen();
export const canUseFullScreen = () => mod?.canUseFullScreen() ?? true;
export const openFullScreenSettings = () => mod?.openFullScreenSettings();
export const isStrictBatteryBrand = () => mod?.isStrictBatteryBrand() ?? false;
export const isBatteryUnrestricted = () => mod?.isBatteryUnrestricted() ?? true;
export const openAppSettings = () => mod?.openAppSettings();
// iPhone: camera + microphone allowed? Asks with iPhone's own pop-ups.
export const mediaPermission = () => mod?.mediaPermission?.() ?? 'granted';
export const requestMedia = async () => (mod?.requestMedia ? mod.requestMedia() : true);
// iPhone: close Apple's call screen when the call ends in the app (Android: nothing).
export const endCall = (callId: string) => mod?.endCall?.(callId);
// iPhone: this phone's VoIP address for ringing (null on Android / not known yet).
export const voipToken = () => mod?.voipToken?.() ?? null;
export function onVoipToken(fn: (token: string) => void) {
  return mod?.voipToken ? mod.addListener('onVoipToken', (e) => fn(e.token)) : undefined;
}
// iPhone: Decline / hang-up pressed on Apple's call screen.
export function onDecline(fn: (callId: string) => void) {
  return mod?.voipToken ? mod.addListener('onDecline', (e) => fn(e.callId)) : undefined;
}
export function onHangUp(fn: (callId: string) => void) {
  return mod?.voipToken ? mod.addListener('onHangUp', (e) => fn(e.callId)) : undefined;
}
export function onAnswer(fn: (callId: string) => void) {
  return mod?.addListener('onAnswer', (e) => fn(e.callId));
}
