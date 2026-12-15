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
  // Android (builds from 2026-12-01): call keeps going outside the app.
  startOngoingCall?(callId: string, name: string, video: boolean): boolean;
  stopOngoingCall?(): void;
  setPictureInPicture?(on: boolean): void;
  isInPictureInPicture?(): boolean;
  addListener(event: 'onEndCall', fn: (e: { callId: string }) => void): { remove(): void };
  addListener(event: 'onPipChange', fn: (e: { inPip: boolean }) => void): { remove(): void };
  // iPhone only (ios/ part):
  mediaPermission?(): 'granted' | 'denied' | 'undetermined';
  requestMedia?(): Promise<boolean>;
  endCall?(callId: string): void;
  voipToken?(): string | null;
  audioRoutes?(): string[];
  audioRoute?(): string;
  setAudioRoute?(route: string): void;
  selectStartAudioRoute?(video: boolean): string;
  isAudioRouteEmpty?(): boolean;
  repairCallAudio?(): boolean;
  setCallMuted?(muted: boolean): void;
  addListener(event: 'onMute', fn: (e: { callId: string; muted: boolean }) => void): { remove(): void };
  addListener(event: 'onDecline' | 'onHangUp', fn: (e: { callId: string }) => void): { remove(): void };
  addListener(event: 'onVoipToken', fn: (e: { token: string }) => void): { remove(): void };
  // iPhone (builds from 2026-12-15): app swiped away during a call.
  setLeaveOnQuit?(callId: string, url: string, key: string, token: string): void;
  clearLeaveOnQuit?(): void;
  // iPhone (builds from 2026-12-01): rang while on another call.
  takePendingBusy?(): string[];
  addListener(event: 'onBusy', fn: (e: { callId: string }) => void): { remove(): void };
};

const mod = requireOptionalNativeModule<CallRingModule>('CallRing');

export const available = !!mod;
export const showIncoming = (callId: string, name: string, video: boolean) => mod?.showIncoming(callId, name, video);
export const cancelIncoming = (callId: string) => mod?.cancelIncoming(callId);
// Already on a phone or WhatsApp call? (Older builds: false.)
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
// iPhone (builds from 2026-11-30): call sound outputs. null = this build can't do it.
export const audioRoutes = () => mod?.audioRoutes?.() ?? null;
export const audioRoute = () => mod?.audioRoute?.() ?? null;
export const canChooseAudioRoute = () => !!mod?.setAudioRoute;
export const setAudioRoute = (route: string) => mod?.setAudioRoute?.(route);
// iPhone (builds from 2026-12-15): earphones if connected, else speaker (video) / earpiece (audio).
export const canSelectStartAudioRoute = () => !!mod?.selectStartAudioRoute;
export const selectStartAudioRoute = (video: boolean) => mod?.selectStartAudioRoute?.(video) ?? null;
// iPhone (builds from 2026-12-15): the call's sound session stopped? Switch it back on.
export const canRepairCallAudio = () => !!mod?.repairCallAudio;
export const isAudioRouteEmpty = () => mod?.isAudioRouteEmpty?.() ?? false;
export const repairCallAudio = () => mod?.repairCallAudio?.() ?? false;
// iPhone (builds from 2026-11-30): keep the app's mute and Apple's call screen mute the same.
export const setCallMuted = (muted: boolean) => mod?.setCallMuted?.(muted);
export function onCallMuted(fn: (muted: boolean) => void) {
  return mod?.setCallMuted ? mod.addListener('onMute', (e) => fn(e.muted)) : undefined;
}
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
// iPhone (builds from 2026-12-01): a call rang while the parent was on another
// call. The native part noticed it before JS was running, so JS asks for the list.
export const takePendingBusy = () => mod?.takePendingBusy?.() ?? [];
export function onBusy(fn: () => void) {
  return mod?.takePendingBusy ? mod.addListener('onBusy', () => fn()) : undefined;
}
// iPhone (builds from 2026-12-15): swiping the app away kills it before JS can say
// "I hung up", so the native part sends parent_leave_call itself as the app closes.
export const canLeaveOnQuit = () => !!mod?.setLeaveOnQuit;
export const setLeaveOnQuit = (callId: string, url: string, key: string, token: string) =>
  mod?.setLeaveOnQuit?.(callId, url, key, token);
export const clearLeaveOnQuit = () => mod?.clearLeaveOnQuit?.();
// Android (builds from 2026-12-01): "Ongoing call" notification, so the microphone
// and camera keep working when the parent goes to Home or another app.
export const startOngoingCall = (callId: string, name: string, video: boolean) =>
  mod?.startOngoingCall?.(callId, name, video) ?? false;
export const stopOngoingCall = () => mod?.stopOngoingCall?.();
// Android: video call shrinks into a small floating window on Home.
export const setPictureInPicture = (on: boolean) => mod?.setPictureInPicture?.(on);
export const isInPictureInPicture = () => mod?.isInPictureInPicture?.() ?? false;
export function onPictureInPicture(fn: (inPip: boolean) => void) {
  return mod?.setPictureInPicture ? mod.addListener('onPipChange', (e) => fn(e.inPip)) : undefined;
}
// Android: "End call" in the ongoing-call notification, or the app swiped away.
export function onEndCallOutside(fn: (callId: string) => void) {
  return mod?.startOngoingCall ? mod.addListener('onEndCall', (e) => fn(e.callId)) : undefined;
}
export function onAnswer(fn: (callId: string) => void) {
  return mod?.addListener('onAnswer', (e) => fn(e.callId));
}
