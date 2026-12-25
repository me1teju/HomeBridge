// Is this computer a registered kiosk? Checked at start-up and every minute;
// the same check is the kiosk's "still online" signal for the Super app.
import type { LoginMode } from './types.ts';

export type KioskStatus =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'unpaired' }
  | { state: 'disabled'; kioskName: string }
  | { state: 'ready'; kioskId: string; kioskName: string; loginMode: LoginMode };

type Result<T> = Promise<{ data: T | null; error: { message: string } | null }>;
export type KioskApi = {
  auth: { getSession(): Promise<unknown>; kioskAnonymous(): Result<unknown> };
  kiosk: { status(appVersion: string): Result<any>; pair(code: string): Result<any> };
};

export function createKiosk({
  api,
  appVersion,
  onPinHash = () => {},
  onChange = () => {},
}: {
  api: KioskApi;
  appVersion: string;
  onPinHash?: (hash: string | null) => void;
  onChange?: () => void;
}) {
  let status: KioskStatus = { state: 'loading' };
  let running: Promise<void> | null = null;

  const set = (next: KioskStatus) => {
    status = next;
    onChange();
  };
  // A working kiosk keeps its screen and just tries again next time.
  const failed = (message: string) => {
    if (status.state !== 'ready') set({ state: 'error', message });
  };

  async function check() {
    // The computer's own sign-in: made once, then kept.
    if (!(await api.auth.getSession())) {
      const { error } = await api.auth.kioskAnonymous();
      if (error) return failed(`Can't connect to the server: ${error.message}`);
    }
    const { data, error } = await api.kiosk.status(appVersion);
    if (error) return failed(error.message);
    if (!data.paired) return set({ state: 'unpaired' });
    onPinHash(data.unlock_pin_hash ?? null);
    if (!data.enabled) return set({ state: 'disabled', kioskName: data.kiosk_name });
    const mode = data.login_mode;
    set({
      state: 'ready',
      kioskId: data.kiosk_id,
      kioskName: data.kiosk_name,
      loginMode: mode === 'card' || mode === 'id_or_card' ? mode : 'id',
    });
  }

  const refresh = () => (running ??= check().finally(() => (running = null)));

  return {
    state: () => ({ status }),
    refresh,
    /** null = paired; otherwise what to show. */
    async pair(code: string): Promise<string | null> {
      const { data, error } = await api.kiosk.pair(code);
      if (error) return error.message;
      if (!data.ok) return data.error as string;
      await running; // a check begun before pairing would be out of date
      await refresh();
      return null;
    },
  };
}
