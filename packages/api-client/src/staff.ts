import type { Http, Query } from './http';
import type { HistoryFilter } from './types';

export type NewStudent = {
  name: string;
  card_uid: string;
  parents: { name: string; phone: string }[];
  zone_id?: string | null;
  recharge?: number | null;
};

/** A random UUID. (React Native has no `crypto.randomUUID`.) */
const randomId = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const n = Math.floor(Math.random() * 16);
    return (c === 'x' ? n : (n & 3) | 8).toString(16);
  });
/** How long an unanswered recharge is still treated as the same one. */
const SAME_RECHARGE_MS = 10 * 60 * 1000;

export function staffApi(http: Http) {
  const get = <T>(path: string, query?: Query) => http.request<T>('GET', path, { query });
  const send = <T = null>(method: string, path: string, body: object = {}) => http.request<T>(method, path, { body });
  const history = <T>(kind: string, filter: HistoryFilter) => get<T>(`/v1/staff/history/${kind}`, filter as Query);

  // Recharges with no real answer yet (no network, or the server failed). Sending
  // one again keeps its number, so the server adds the money only once.
  const unanswered = new Map<string, { id: string; at: number }>();
  const recharge = async <T>(studentId: string, uid: string, amount: number) => {
    const key = `${studentId} ${amount}`;
    const before = unanswered.get(key);
    const request = before && Date.now() - before.at < SAME_RECHARGE_MS ? before : { id: randomId(), at: Date.now() };
    unanswered.set(key, request);
    const reply = await send<T>('POST', '/v1/staff/recharges/by-card', {
      student_id: studentId,
      card_uid: uid,
      amount,
      request_id: request.id,
    });
    const answered = !reply.error || (reply.error.status >= 400 && reply.error.status < 500);
    if (answered) unanswered.delete(key);
    return reply;
  };
  return {
    me: <T = unknown>() => get<T>('/v1/me'),
    operators: <T = unknown>() => get<T>('/v1/staff/operators'),
    today: <T = unknown>(since?: string) => get<T>('/v1/staff/home/today', { since }),

    students: <T = unknown>(filter: { q?: string; all?: boolean; limit?: number; offset?: number } = {}) =>
      get<T>('/v1/staff/students', filter),
    student: <T = unknown>(id: string) => get<T>(`/v1/staff/students/${id}`),
    addStudent: <T = unknown>(input: NewStudent) => send<T>('POST', '/v1/staff/students', input),
    renameStudent: <T = unknown>(id: string, name: string) => send<T>('PATCH', `/v1/staff/students/${id}`, { name }),
    deleteStudent: (id: string) => send('DELETE', `/v1/staff/students/${id}`),
    blockStudent: <T = unknown>(id: string, blocked: boolean, reason: string | null) =>
      send<T>('POST', `/v1/staff/students/${id}/block`, { blocked, reason }),
    recharges: <T = unknown>(studentId: string, since?: string) =>
      get<T>(`/v1/staff/students/${studentId}/recharges`, { since }),
    contactFees: <T = unknown>(studentId: string, since?: string) =>
      get<T>(`/v1/staff/students/${studentId}/contact-fees`, { since }),
    setContact: <T = unknown>(studentId: string, slot: number, name: string, phone: string, expectedFee: number | null) =>
      send<T>('PUT', `/v1/staff/students/${studentId}/contacts/${slot}`, { name, phone, expected_fee: expectedFee }),
    removeContact: (studentId: string, slot: number) => send('DELETE', `/v1/staff/students/${studentId}/contacts/${slot}`),
    contactFee: () => get<number>('/v1/staff/contact-fee'),
    revertContactFee: <T = unknown>(feeId: number) => send<T>('POST', `/v1/staff/contact-fees/${feeId}/revert`),

    lookupCard: <T = unknown>(uid: string) => send<T>('POST', '/v1/staff/cards/lookup', { uid }),
    blockCard: <T = unknown>(rollNumber: string, reason: string) =>
      send<T>('POST', '/v1/staff/cards/block', { roll_number: rollNumber, reason }),
    rechargeByCard: <T = unknown>(studentId: string, uid: string, amount: number) => recharge<T>(studentId, uid, amount),
    revertRecharge: <T = unknown>(rechargeId: number, reason?: string | null) =>
      send<T>('POST', `/v1/staff/recharges/${rechargeId}/revert`, { reason: reason ?? null }),

    history: {
      recharges: <T = unknown>(filter: HistoryFilter = {}) => history<T>('recharges', filter),
      contacts: <T = unknown>(filter: HistoryFilter = {}) => history<T>('contacts', filter),
      cards: <T = unknown>(filter: HistoryFilter = {}) => history<T>('cards', filter),
      calls: <T = unknown>(filter: HistoryFilter = {}) => history<T>('calls', filter),
    },

    kiosks: <T = unknown>() => get<T>('/v1/staff/kiosks'),
    kiosk: <T = unknown>(id: string) => get<T>(`/v1/staff/kiosks/${id}`),
  };
}
