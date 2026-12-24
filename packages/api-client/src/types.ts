// Shapes shared by the client and the apps. Field names are the server's.

/** Every call answers this way, like the Supabase client the apps used before. */
export type Result<T> = { data: T; error: null } | { data: null; error: ApiError };

export type ApiError = {
  /** Written for people: show it as it is. */
  message: string;
  /** HTTP status, or 0 when the server could not be reached. */
  status: number;
  code?: string;
};

export type Kind = 'super' | 'zone' | 'parent' | 'kiosk';

export type Session = {
  access_token: string;
  refresh_token: string;
  userId: string;
  kind: Kind;
  /** 'aal2' once a super user has typed their authenticator code. */
  aal: 'aal1' | 'aal2';
  /** When the access token stops working, in seconds since 1970. */
  expiresAt: number;
};

export type AuthEvent = 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED';

export interface TokenStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

export type CallType = 'audio' | 'video';

export type StartedCall = {
  call_id: string;
  room: string;
  call_type: CallType;
  contact_name: string;
  slot: number;
  rate: number;
  livekit_url: string;
  token: string;
};

export type AnsweredCall = {
  call_id: string;
  room: string;
  slot: number;
  call_type: CallType;
  student_name: string;
  livekit_url: string;
  token: string;
};

export type KioskEvent = { type: 'ready' | 'notice' | 'call_status' | 'resync' | 'session_ended'; session_id?: string; call_id?: string };

export type HistoryFilter = {
  from?: string | null;
  to?: string | null;
  student_id?: string | null;
  staff_id?: string | null;
  limit?: number;
  offset?: number;
};
