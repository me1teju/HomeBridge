// HomeBridge's own ringing (Android). See android/.../Ringer.kt.
// On iPhone, in the browser or on an older build the native part is missing:
// then everything does nothing.
import { requireOptionalNativeModule } from 'expo';

type CallRingModule = {
  showIncoming(callId: string, name: string, video: boolean): void;
  cancelIncoming(callId: string): void;
  takePendingAnswer(): string | null;
  takePendingDecline(): string | null;
  leaveLockScreen(): void;
  canUseFullScreen(): boolean;
  openFullScreenSettings(): void;
  isStrictBatteryBrand(): boolean;
  isBatteryUnrestricted(): boolean;
  openAppSettings(): void;
  addListener(event: 'onAnswer', fn: (e: { callId: string }) => void): { remove(): void };
};

const mod = requireOptionalNativeModule<CallRingModule>('CallRing');

export const available = !!mod;
export const showIncoming = (callId: string, name: string, video: boolean) => mod?.showIncoming(callId, name, video);
export const cancelIncoming = (callId: string) => mod?.cancelIncoming(callId);
export const takePendingAnswer = () => mod?.takePendingAnswer() ?? null;
export const takePendingDecline = () => mod?.takePendingDecline() ?? null;
export const leaveLockScreen = () => mod?.leaveLockScreen();
export const canUseFullScreen = () => mod?.canUseFullScreen() ?? true;
export const openFullScreenSettings = () => mod?.openFullScreenSettings();
export const isStrictBatteryBrand = () => mod?.isStrictBatteryBrand() ?? false;
export const isBatteryUnrestricted = () => mod?.isBatteryUnrestricted() ?? true;
export const openAppSettings = () => mod?.openAppSettings();
export function onAnswer(fn: (callId: string) => void) {
  return mod?.addListener('onAnswer', (e) => fn(e.callId));
}
