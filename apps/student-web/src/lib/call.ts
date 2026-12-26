// One call, from the kiosk's side. The server decides everything about money:
// it starts the clock when the family member joins, charges each minute and
// ends the call when the balance runs out. This only asks, shows and hangs up.
import { RING_SECONDS, type Lost } from './callRules.ts';
import type { CallStatus } from './types.ts';

const POLL_MS = 2000;
/** About 4 minutes; long before that the server has ended a call nobody is in. */
const END_TRIES = 30;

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
  endCall(id: string, reason: string): Promise<{ error: { message: string; status: number } | null }>;
  addToCall(id: string, slot: number): Result<unknown>;
};

export type CallState = {
  phase: 'starting' | 'error' | 'live' | 'ending' | 'over';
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
  sleep = (ms) => new Promise<void>((done) => setTimeout(done, ms)),
}: {
  api: CallApi;
  sessionId: string;
  slot: number;
  type: CallType;
  now: () => number;
  onChange?: () => void;
  sleep?: (ms: number) => Promise<void>;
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
  let asked = 0; // status requests sent…
  let applied = 0; // …and the newest one whose answer was used
  let ending = false;
  let left = false; // the call screen is gone

  const set = (change: Partial<CallState>) => {
    state = { ...state, ...change };
    onChange();
  };

  const watching = () => state.phase === 'live' || state.phase === 'ending';

  async function poll() {
    const call = state.call;
    if (!call || !watching()) return;
    lastPoll = now();
    const request = ++asked;
    const { data, error } = await api.callStatus(call.call_id);
    if (error || !data) return; // try again next time
    // Answers can arrive out of order, or after the call has moved on.
    if (request < applied || !watching()) return;
    applied = request;
    const status = data as CallStatus;
    const running = status.status === 'ringing' || status.status === 'connected';
    set({
      status,
      offset: new Date(status.server_now).getTime() - now(),
      phase: running ? state.phase : 'over',
    });
  }

  /** Until the server has it: on weak Wi-Fi one try is not enough, and the call is charged. */
  async function tellServer(id: string, reason: string) {
    for (let attempt = 0; attempt < END_TRIES; attempt++) {
      const reply = await api.endCall(id, reason).catch(() => ({ error: { status: 0 } }));
      const status = reply.error?.status;
      // Done, or a "no" that asking again won't change.
      if (status === undefined || (status >= 400 && status < 500 && status !== 429)) return;
      await sleep(Math.min(1000 * 2 ** attempt, 10_000));
    }
  }

  async function hangUp(reason: 'hung_up' | 'no_answer' | 'no_balance' = 'hung_up') {
    if (!state.call || ending) return;
    ending = true;
    // The screen lets go of the camera and microphone now, whatever the server says.
    if (state.phase === 'live') set({ phase: 'ending' });
    await tellServer(state.call.call_id, reason);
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
        if (data) await tellServer((data as Started).call_id, 'hung_up');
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

    /** Still using the kiosk: the 2-minute logout waits. Not on an error or summary screen. */
    inProgress: () => state.phase === 'starting' || state.phase === 'live',

    /** Twice a second or so: asks how the call is going and hangs up when due. */
    tick() {
      if (state.phase === 'ending' && now() - lastPoll >= POLL_MS) void poll();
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
