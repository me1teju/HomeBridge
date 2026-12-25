// One call, from the kiosk's side. The server decides everything about money:
// it starts the clock when the family member joins, charges each minute and
// ends the call when the balance runs out. This only asks, shows and hangs up.
import { RING_SECONDS, type Lost } from './callRules.ts';
import type { CallStatus } from './types.ts';

const POLL_MS = 2000;

export type CallType = 'audio' | 'video';
export type Started = {
  call_id: string;
  contact_name: string;
  call_type: CallType;
  livekit_url: string;
  token: string;
};

type Result<T> = Promise<{ data: T | null; error: { message: string } | null }>;
export type CallApi = {
  startCall(sessionId: string, slot: number, type: CallType): Result<any>;
  callStatus(id: string): Result<any>;
  endCall(id: string, reason: string): Result<unknown>;
  addToCall(id: string, slot: number): Result<unknown>;
};

export type CallState = {
  phase: 'starting' | 'error' | 'live' | 'over';
  call: Started | null;
  status: CallStatus | null;
  error: string | null;
  adding: number | null;
  /** Server time minus this computer's time. */
  offset: number;
  startedAt: number;
  lost: Lost;
};

export function createCall({
  api,
  sessionId,
  slot,
  type,
  now,
  onChange = () => {},
}: {
  api: CallApi;
  sessionId: string;
  slot: number;
  type: CallType;
  now: () => number;
  onChange?: () => void;
}) {
  let state: CallState = {
    phase: 'starting',
    call: null,
    status: null,
    error: null,
    adding: null,
    offset: 0,
    startedAt: now(),
    lost: null,
  };
  let lastPoll = 0;
  let ending = false;
  let left = false; // the call screen is gone

  const set = (change: Partial<CallState>) => {
    state = { ...state, ...change };
    onChange();
  };

  async function poll() {
    const call = state.call;
    if (!call || state.phase !== 'live') return;
    lastPoll = now();
    const { data, error } = await api.callStatus(call.call_id);
    if (error || !data) return; // try again next time
    const status = data as CallStatus;
    set({
      status,
      offset: new Date(status.server_now).getTime() - now(),
      phase: status.status === 'ringing' || status.status === 'connected' ? 'live' : 'over',
    });
  }

  async function hangUp(reason: 'hung_up' | 'no_answer' | 'no_balance' = 'hung_up') {
    if (!state.call || ending) return;
    ending = true;
    await api.endCall(state.call.call_id, reason).catch(() => {});
    await poll();
  }

  return {
    state: () => state,
    ending: () => ending,
    poll,
    hangUp,

    async start() {
      const { data, error } = await api.startCall(sessionId, slot, type);
      // Gone already (logged out, or the screen closed): don't leave it ringing.
      if (left) {
        if (data) await api.endCall((data as Started).call_id, 'hung_up');
        return;
      }
      if (error) return set({ phase: 'error', error: error.message });
      set({ phase: 'live', call: data as Started, startedAt: now() });
      await poll();
    },

    /** null = ringing them now; otherwise why not. */
    async add(addSlot: number): Promise<string | null> {
      if (!state.call || state.adding !== null) return null;
      set({ adding: addSlot });
      const { error } = await api.addToCall(state.call.call_id, addSlot);
      set({ adding: null });
      if (error) return error.message;
      await poll();
      return null;
    },

    /** Twice a second or so: asks how the call is going and hangs up when due. */
    tick() {
      if (state.phase !== 'live') return;
      const status = state.status;
      if (status?.status === 'ringing' && now() - state.startedAt > RING_SECONDS * 1000) void hangUp('no_answer');
      if (
        status?.status === 'connected' &&
        !status.can_pay_next_minute &&
        status.paid_until &&
        now() + state.offset >= new Date(status.paid_until).getTime()
      ) {
        void hangUp('no_balance');
      }
      if (now() - lastPoll >= POLL_MS) void poll();
      onChange(); // the clocks on screen
    },

    /**
     * This kiosk can't join the call (or can't be heard): end it before the
     * student pays for it, and say why.
     */
    async mediaFailed(message: string) {
      if (state.phase !== 'live') return;
      set({ phase: 'error', error: message });
      await hangUp('hung_up');
    },

    lostNames(names: string[]) {
      if (names.length) set({ lost: { names, at: now() } });
    },

    /** The screen is going away: a call still running ends. */
    dispose() {
      left = true;
      if (state.phase === 'live') void hangUp('hung_up');
    },
  };
}
