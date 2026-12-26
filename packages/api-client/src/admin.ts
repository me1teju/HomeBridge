// Super users only.
import type { Http, Query } from './http';

type Range = { from: string; to: string; zones?: string[] | null };

const range = ({ from, to, zones }: Range): Query => ({ from, to, zones: zones?.length ? zones.join(',') : undefined });

export function superApi(http: Http) {
  const get = <T>(path: string, query?: Query) => http.request<T>('GET', path, { query });
  const send = <T = null>(method: string, path: string, body: object = {}) => http.request<T>(method, path, { body });
  return {
    zones: <T = unknown>() => get<T>('/v1/super/zones'),
    createZone: (loginId: string, name: string, pin: string) =>
      send<{ id: string }>('POST', '/v1/super/zones', { login_id: loginId, name, pin }),
    updateZone: (id: string, loginId: string, name: string) => send('PATCH', `/v1/super/zones/${id}`, { login_id: loginId, name }),
    zonePin: (id: string) => get<string | null>(`/v1/super/zones/${id}/pin`),
    setZonePin: (id: string, pin: string) => send('POST', `/v1/super/zones/${id}/pin`, { pin }),
    blockZone: (id: string, blocked: boolean) => send('POST', `/v1/super/zones/${id}/block`, { blocked }),
    removeZone: (id: string, moveKiosksTo: string | null) =>
      send<number>('DELETE', `/v1/super/zones/${id}`, { move_kiosks_to: moveKiosksTo }),
    setZoneKiosks: (id: string, enabled: boolean) => send<number>('POST', `/v1/super/zones/${id}/kiosks-enabled`, { enabled }),
    zoneRechargesToday: <T = unknown>(id: string) => get<T>(`/v1/super/zones/${id}/recharges-today`),

    staff: <T = unknown>() => get<T>('/v1/super/staff'),
    setStaffActive: (id: string, active: boolean, moveKiosksTo?: string | null) =>
      send<number>('PATCH', `/v1/super/staff/${id}/active`, { active, move_kiosks_to: moveKiosksTo ?? null }),

    createKiosk: (name: string, location: string | null, operatorId: string | null) =>
      send<string>('POST', '/v1/super/kiosks', { name, location, operator_id: operatorId }),
    updateKiosk: (id: string, name: string, location: string) => send('PATCH', `/v1/super/kiosks/${id}`, { name, location }),
    setKioskEnabled: (id: string, enabled: boolean) => send('POST', `/v1/super/kiosks/${id}/enabled`, { enabled }),
    setKioskOperator: (id: string, operatorId: string | null) => send('POST', `/v1/super/kiosks/${id}/operator`, { operator_id: operatorId }),
    setKioskPin: (id: string, pin: string) => send('POST', `/v1/super/kiosks/${id}/pin`, { pin }),
    setKioskLoginMode: (id: string, mode: string) => send('POST', `/v1/super/kiosks/${id}/login-mode`, { mode }),
    kioskPairingCode: (id: string) => send<string>('POST', `/v1/super/kiosks/${id}/pairing-code`),

    setStudentZone: <T = unknown>(studentId: string, zoneId: string | null) =>
      send<T>('PUT', `/v1/super/students/${studentId}/zone`, { zone_id: zoneId }),
    unblockCard: <T = unknown>(rollNumber: string) => send<T>('POST', '/v1/super/cards/unblock', { roll_number: rollNumber }),

    insights: <T = unknown>(input: Range) => get<T>('/v1/super/insights', range(input)),
    spendPerStudent: <T = unknown>(input: Range) => get<T>('/v1/super/insights/spend-per-student', range(input)),
    cardTokenResets: <T = unknown>(input: Range) => get<T>('/v1/super/card-token-resets', range(input)),

    balanceCheck: <T = unknown>() => get<T>('/v1/super/balance-check'),
    runBalanceCheck: <T = unknown>() => send<T>('POST', '/v1/super/balance-check/run'),
    acceptDifference: <T = unknown>(studentId: string, note: string) =>
      send<T>('POST', '/v1/super/balance-check/accept', { student_id: studentId, note }),
    balanceChanges: <T = unknown>(studentId: string) => get<T>('/v1/super/balance-changes', { student_id: studentId }),

    rechargeLimits: <T = unknown>() => get<T>('/v1/super/recharge-limits'),
    setRechargeLimits: <T = unknown>(notifyAt: number, stopAt: number) =>
      send<T>('PUT', '/v1/super/recharge-limits', { notify_at: notifyAt, stop_at: stopAt }),
    rechargeLimitChanges: <T = unknown>() => get<T>('/v1/super/recharge-limits/changes'),
    rechargeAlerts: <T = unknown>() => get<T>('/v1/super/recharge-limits/alerts'),
    unlockRecharges: <T = unknown>(alertId: number) => send<T>('POST', `/v1/super/recharge-limits/alerts/${alertId}/unlock`),
    dismissAlert: (alertId: number) => send('POST', `/v1/super/recharge-limits/alerts/${alertId}/dismiss`),

    tokenSettings: <T = unknown>() => get<T>('/v1/super/token-settings'),
    tokenSettingChanges: <T = unknown>() => get<T>('/v1/super/token-settings/changes'),
    setCallPrices: <T = unknown>(video: number, audio: number, free: boolean) =>
      send<T>('PUT', '/v1/super/token-settings/call-prices', { video, audio, free }),
    setContactFee: <T = unknown>(on: boolean, fee: number) =>
      send<T>('PUT', '/v1/super/token-settings/contact-fee', { on, fee }),

    setPushToken: (token: string) => send('PUT', '/v1/super/push-tokens', { token }),
    clearPushToken: (token: string) => send('DELETE', '/v1/super/push-tokens', { token }),
  };
}
