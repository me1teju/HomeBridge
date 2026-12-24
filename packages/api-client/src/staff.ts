import type { Http, Query } from './http';
import type { HistoryFilter } from './types';

export type NewStudent = {
  name: string;
  card_uid: string;
  parents: { name: string; phone: string }[];
  zone_id?: string | null;
  recharge?: number | null;
};

export function staffApi(http: Http) {
  const get = <T>(path: string, query?: Query) => http.request<T>('GET', path, { query });
  const send = <T = null>(method: string, path: string, body: object = {}) => http.request<T>(method, path, { body });
  const history = <T>(kind: string, filter: HistoryFilter) => get<T>(`/v1/staff/history/${kind}`, filter as Query);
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
    rechargeByCard: <T = unknown>(studentId: string, uid: string, amount: number) =>
      send<T>('POST', '/v1/staff/recharges/by-card', { student_id: studentId, card_uid: uid, amount }),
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
