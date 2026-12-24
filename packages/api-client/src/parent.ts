import type { Http } from './http';
import type { AnsweredCall } from './types';

export function parentApi(http: Http) {
  const get = <T>(path: string) => http.request<T>('GET', path);
  const post = <T = null>(path: string, body: object = {}) => http.request<T>('POST', path, { body });
  return {
    profile: (phone: string, name: string) => post<{ ok: boolean }>('/v1/auth/parent/profile', { phone, name }),
    claimDevice: (deviceId: string) => post('/v1/parent/device', { device_id: deviceId }),
    home: <T = unknown>() => get<T>('/v1/parent/home'),
    ringing: <T = unknown>() => get<T>('/v1/parent/ringing'),
    recentCalls: <T = unknown>() => get<T>('/v1/parent/calls/recent'),
    notifications: <T = unknown>() => get<T>('/v1/parent/notifications'),
    markRead: () => post('/v1/parent/notifications/read'),
    callMe: <T = unknown>(studentId: string) => post<T>('/v1/parent/call-me', { student_id: studentId }),
    setPushToken: (fcmToken: string, voipToken?: string | null) =>
      http.request<null>('PUT', '/v1/parent/push-tokens', {
        body: voipToken ? { fcm_token: fcmToken, voip_token: voipToken } : { fcm_token: fcmToken },
      }),
    clearPushToken: (token: string) => http.request<null>('DELETE', '/v1/parent/push-tokens', { body: { token } }),
    answer: (callId: string) => post<AnsweredCall>(`/v1/parent/calls/${callId}/answer`),
    decline: (callId: string) => post(`/v1/parent/calls/${callId}/decline`),
    leave: (callId: string) => post(`/v1/parent/calls/${callId}/leave`),
    onOtherCall: (callId: string) => post(`/v1/parent/calls/${callId}/busy`),
    startTestCall: (token: string) => post<string>('/v1/parent/test-call', { token }),
    answerTestCall: (testId: string) => post(`/v1/parent/test-call/${testId}/answer`),
  };
}
