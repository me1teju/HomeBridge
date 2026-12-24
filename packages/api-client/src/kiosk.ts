import type { Http } from './http';
import type { CallType, KioskEvent, StartedCall } from './types';

export type SocketLike = {
  send(data: string): void;
  close(): void;
  onopen?: any;
  onmessage?: any;
  onclose?: any;
  onerror?: any;
};
export type SocketClass = new (url: string) => SocketLike;

export function kioskApi(http: Http, Socket?: SocketClass) {
  const get = <T>(path: string, query?: Record<string, string | undefined>) => http.request<T>('GET', path, { query });
  const post = <T = null>(path: string, body: object = {}) => http.request<T>('POST', path, { body });

  /**
   * Live "something changed" events for a student session. Reconnects with
   * growing pauses until stopped or the session ends. Returns a stop function.
   */
  function watch(
    sessionId: string,
    onEvent: (event: KioskEvent) => void,
    { retryMs = 1000, silenceMs = 35_000 } = {},
  ) {
    const WebSocketClass = Socket ?? (globalThis as unknown as { WebSocket: SocketClass }).WebSocket;
    let socket: SocketLike | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let silence: ReturnType<typeof setTimeout> | undefined;
    let delay = retryMs;
    let stopped = false;
    let refused = false;

    const retry = () => {
      clearTimeout(silence);
      if (stopped) return;
      timer = setTimeout(open, delay);
      delay = Math.min(delay * 2, 30_000);
    };

    // The server pings every 10 s. A dead connection can stay "open" for ever.
    const expectSomething = (next: SocketLike) => {
      clearTimeout(silence);
      silence = setTimeout(() => {
        // Don't wait to be told: a dead connection may never report closing.
        next.onopen = next.onmessage = next.onclose = null;
        next.close();
        retry();
      }, silenceMs);
    };

    async function open() {
      // Closed without ever being accepted: the token may have been ended early.
      if (refused) await http.refresh();
      const token = await http.accessToken();
      if (stopped || !token) return retry();
      const next = new WebSocketClass(`${http.base.replace(/^http/, 'ws')}/v1/ws/kiosk/${sessionId}`);
      socket = next;
      refused = true;
      expectSomething(next);
      next.onopen = () => next.send(JSON.stringify({ token }));
      next.onmessage = (message: { data: string }) => {
        const event = JSON.parse(message.data) as KioskEvent | { type: 'ping' };
        refused = false;
        delay = retryMs;
        expectSomething(next);
        if (event.type === 'ping') return;
        if (event.type === 'session_ended') stopped = true;
        onEvent(event);
      };
      next.onerror = () => {};
      next.onclose = retry;
    }

    void open();
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(silence);
      socket?.close();
    };
  }

  return {
    watch,
    pair: <T = unknown>(code: string) => post<T>('/v1/kiosk/pair', { code }),
    status: <T = unknown>(appVersion?: string) => get<T>('/v1/kiosk/status', { app_version: appVersion }),
    reportUnlock: (unlockedAt: string) => post('/v1/kiosk/unlock-log', { unlocked_at: unlockedAt }),
    login: <T = unknown>(studentCode: string) => post<T>('/v1/kiosk/sessions/login', { student_code: studentCode }),
    loginCard: <T = unknown>(uid: string) => post<T>('/v1/kiosk/sessions/login-card', { uid }),
    session: <T = unknown>(id: string) => get<T>(`/v1/kiosk/sessions/${id}`),
    logout: (id: string, reason: 'logout' | 'timeout' | 'card_removed') => post(`/v1/kiosk/sessions/${id}/logout`, { reason }),
    markNoticesRead: (id: string) => post(`/v1/kiosk/sessions/${id}/notices/read`),
    startCall: (sessionId: string, slot: number, callType: CallType) =>
      post<StartedCall>('/v1/kiosk/calls', { session_id: sessionId, slot, call_type: callType }),
    addToCall: <T = unknown>(callId: string, slot: number) => post<T>(`/v1/kiosk/calls/${callId}/participants`, { slot }),
    callStatus: <T = unknown>(callId: string) => get<T>(`/v1/kiosk/calls/${callId}`),
    endCall: (callId: string, reason: string) => post(`/v1/kiosk/calls/${callId}/end`, { reason }),
  };
}
