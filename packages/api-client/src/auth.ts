import type { Http, Tokens } from './http';
import type { Result } from './types';

export function authApi(http: Http) {
  /** A sign-in: on success the session is stored. No token is sent. */
  async function signIn<T extends object = object>(path: string, body: object): Promise<Result<T & Tokens>> {
    const result = await http.request<T & Tokens>('POST', path, { body, signedIn: false });
    if (result.data?.access_token) await http.setSession(result.data);
    return result;
  }
  const open = <T>(path: string, body: object) => http.request<T>('POST', path, { body, signedIn: false });

  return {
    getSession: () => http.getSession(),
    setSession: (tokens: Tokens) => http.setSession(tokens),
    onChange: http.onChange,
    refresh: () => http.refresh(),
    /** Tells the server, then forgets the session even if it can't be reached. */
    async signOut() {
      if (await http.getSession()) await http.request('POST', '/v1/auth/logout', { body: {} });
      await http.clearSession();
    },

    zoneLogin: (campusId: string, pin: string) => signIn('/v1/auth/zone/login', { campus_id: campusId, pin }),
    superLogin: (email: string, password: string) =>
      signIn<{ mfa_enrolled: boolean }>('/v1/auth/super/login', { email, password }),
    mfaEnroll: () => http.request<{ secret: string; otpauth_url: string }>('POST', '/v1/auth/super/mfa/enroll', { body: {} }),
    async mfaVerify(code: string) {
      const result = await http.request<Tokens>('POST', '/v1/auth/super/mfa/verify', { body: { code } });
      if (result.data?.access_token) await http.setSession(result.data);
      return result;
    },
    superEmailExists: (email: string) => open<{ exists: boolean }>('/v1/auth/super/email-exists', { email }),
    superResetStart: (email: string) => open<{ exists: boolean }>('/v1/auth/super/reset/start', { email }),
    superResetVerify: (email: string, code: string, password: string) =>
      open<{ ok: boolean }>('/v1/auth/super/reset/verify', { email, code, password }),

    parentLogin: (phone: string, password: string, deviceId: string) =>
      signIn('/v1/auth/parent/login', { phone, password, device_id: deviceId }),
    parentSignupCheck: (phone: string) => open<{ ok: boolean; error?: string }>('/v1/auth/parent/signup/check', { phone }),
    parentSignupStart: (phone: string, email: string) =>
      open<{ ok?: boolean; exists?: boolean }>('/v1/auth/parent/signup/start', { phone, email }),
    parentSignupVerify: (input: { email: string; code: string; phone: string; password: string; device_id: string }) =>
      signIn<{ profile_error?: string }>('/v1/auth/parent/signup/verify', input),
    parentResetStart: (email: string) => open<{ exists: boolean }>('/v1/auth/parent/reset/start', { email }),
    parentResetVerify: (input: { email: string; code: string; password: string; device_id: string }) =>
      signIn('/v1/auth/parent/reset/verify', input),
    async deleteParentAccount(password: string) {
      const result = await http.request<{ ok: boolean }>('DELETE', '/v1/auth/parent/account', { body: { password } });
      if (result.data?.ok) await http.clearSession();
      return result;
    },

    kioskAnonymous: () => signIn('/v1/auth/kiosk/anonymous', {}),
  };
}
