import type { AuthEvent, Result, Session, TokenStorage } from './types';

const STORE_KEY = 'hb-session';
/** Refresh a little before the access token runs out. */
const EARLY_SECONDS = 30;
const NO_NETWORK = 'No internet connection. Please check and try again.';
const GENERIC = 'Something went wrong. Please try again.';
/**
 * Every address the apps ask for: plain words and IDs between slashes (the query
 * goes separately). Some IDs come from links that anyone can make, so a value
 * with `..`, `?`, `#`, `%` or similar is refused before anything is sent: it
 * could otherwise turn one request into another (e.g. into "log out").
 */
const SAFE_PATH = /^\/v1(\/[A-Za-z0-9_-]+)+$/;

export type Query = Record<string, string | number | boolean | null | undefined>;

export type HttpOptions = {
  baseUrl: string;
  storage: TokenStorage;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

export type Tokens = { access_token: string; refresh_token: string; expires_in?: number };

/** Writes wait longer: a slow recharge must not look like it never happened. */
const WRITE_TIMEOUT_MS = 45_000;

/** The payload of a JWT. Only read, never trusted: the server checks tokens. */
function payload(token: string): Record<string, unknown> {
  const part = token.split('.')[1] ?? '';
  const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  return JSON.parse(atob(padded)) as Record<string, unknown>;
}

function toSession(tokens: Tokens): Session {
  const claims = payload(tokens.access_token);
  return {
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    userId: String(claims.sub ?? ''),
    kind: claims.kind as Session['kind'],
    aal: claims.aal === 'aal2' ? 'aal2' : 'aal1',
    // By this phone's clock, which may be wrong: count from now.
    expiresAt: tokens.expires_in ? Math.floor(Date.now() / 1000) + tokens.expires_in : Number(claims.exp ?? 0),
  };
}

type Reply = { status: number; data: unknown };

/** `failed`: why there is no new session, when the old one may still be good. */
type Refreshed = { session: Session | null; failed: Reply | null };

export function createHttp(options: HttpOptions) {
  const base = options.baseUrl.replace(/\/+$/, '');
  const send = options.fetch ?? fetch;
  const listeners = new Set<(event: AuthEvent, session: Session | null) => void>();
  let cached: Session | null | undefined;
  let refreshing: Promise<Refreshed> | null = null;

  const emit = (event: AuthEvent, session: Session | null) =>
    listeners.forEach((listener) => listener(event, session));

  async function load(): Promise<Session | null> {
    if (cached !== undefined) return cached;
    try {
      const stored = await options.storage.getItem(STORE_KEY);
      cached = stored ? (JSON.parse(stored) as Session) : null;
    } catch {
      // Unreadable storage: signed out for now, and read again next time.
      return null;
    }
    return cached;
  }

  async function save(tokens: Tokens, event: AuthEvent): Promise<Session> {
    const session = toSession(tokens);
    cached = session;
    try {
      await options.storage.setItem(STORE_KEY, JSON.stringify(session));
    } catch {
      // Kept in memory: the sign-in lasts until the app is closed.
    }
    emit(event, session);
    return session;
  }

  async function clear() {
    const had = await load();
    cached = null;
    try {
      await options.storage.removeItem(STORE_KEY);
    } catch {
      // Gone from memory, which is what the app uses.
    }
    if (had) emit('SIGNED_OUT', null);
  }

  /** One request on the wire. Never throws. */
  async function exchange(method: string, url: string, body: unknown, token: string | null) {
    const abort = new AbortController();
    const limit = options.timeoutMs ?? (method === 'GET' ? 15_000 : WRITE_TIMEOUT_MS);
    const timer = setTimeout(() => abort.abort(), limit);
    try {
      const headers: Record<string, string> = {};
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (token) headers.authorization = `Bearer ${token}`;
      const response = await send(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: abort.signal,
      });
      const text = await response.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      return { status: response.status, data };
    } catch {
      return { status: 0, data: null };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Swaps the refresh token. Many callers at once share one exchange. */
  function exchangeRefresh(): Promise<Refreshed> {
    refreshing ??= (async (): Promise<Refreshed> => {
      const current = await load();
      if (!current) return { session: null, failed: null };
      const reply = await exchange('POST', `${base}/v1/auth/refresh`, { refresh_token: current.refresh_token }, null);
      // Logged out, or in again, while this was on its way: leave that alone.
      if (cached?.refresh_token !== current.refresh_token) return { session: cached ?? null, failed: null };
      const tokens = reply.data as Partial<Tokens> | null;
      if (reply.status === 200 && tokens?.access_token && tokens.refresh_token) {
        return { session: await save(tokens as Tokens, 'TOKEN_REFRESHED'), failed: null };
      }
      // Only "no" ends the sign-in: without network it is kept.
      if (reply.status === 401) {
        await clear();
        return { session: null, failed: null };
      }
      return { session: null, failed: reply.status === 200 ? { status: 502, data: null } : reply };
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  const refresh = async () => (await exchangeRefresh()).session;

  /**
   * Log out: forget the sign-in first, then tell the server, so a slow or dead
   * connection never leaves a shared phone signed in.
   */
  async function signOut(path: string) {
    const session = await load();
    if (!session) return;
    await clear();
    let token = session.access_token;
    if (session.expiresAt - Date.now() / 1000 <= EARLY_SECONDS) {
      const reply = await exchange('POST', `${base}/v1/auth/refresh`, { refresh_token: session.refresh_token }, null);
      token = (reply.data as Partial<Tokens> | null)?.access_token ?? token;
    }
    await exchange('POST', `${base}${path}`, {}, token);
  }

  async function accessToken(): Promise<string | null> {
    const session = await load();
    if (!session) return null;
    if (session.expiresAt - Date.now() / 1000 > EARLY_SECONDS) return session.access_token;
    const fresh = await refresh();
    return fresh?.access_token ?? (await load())?.access_token ?? null;
  }

  async function request<T = unknown>(
    method: string,
    path: string,
    { query, body, signedIn = true }: { query?: Query; body?: unknown; signedIn?: boolean } = {},
  ): Promise<Result<T>> {
    if (!SAFE_PATH.test(path)) return { data: null, error: { message: GENERIC, status: 400 } };
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== null && value !== undefined && value !== '') search.set(key, String(value));
    }
    const url = `${base}${path}${search.size ? `?${search}` : ''}`;
    let token = signedIn ? await accessToken() : null;
    let reply: Reply = await exchange(method, url, body, token);
    if (reply.status === 401 && signedIn && token) {
      // The refresh itself ends the sign-in when the server says so.
      const { session, failed } = await exchangeRefresh();
      if (session && session.access_token !== token) {
        token = session.access_token;
        reply = await exchange(method, url, body, token);
        // A token just issued is refused: the sign-in really is over.
        if (reply.status === 401) await clear();
      } else if (failed) {
        // Couldn't ask just now: say that, not "you are signed out".
        reply = failed;
      }
    }
    if (reply.status >= 200 && reply.status < 300) return { data: reply.data as T, error: null };
    const refusal = reply.data as { error?: string; code?: string } | null;
    return {
      data: null,
      error: {
        message: reply.status === 0 ? NO_NETWORK : (refusal?.error ?? GENERIC),
        status: reply.status,
        ...(refusal?.code ? { code: refusal.code } : {}),
      },
    };
  }

  return {
    base,
    request,
    accessToken,
    refresh,
    signOut,
    getSession: load,
    setSession: (tokens: Tokens) => save(tokens, 'SIGNED_IN'),
    clearSession: clear,
    onChange(listener: (event: AuthEvent, session: Session | null) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type Http = ReturnType<typeof createHttp>;
