import type { AuthEvent, Result, Session, TokenStorage } from './types';

const STORE_KEY = 'hb-session';
/** Refresh a little before the access token runs out. */
const EARLY_SECONDS = 30;
const NO_NETWORK = 'No internet connection. Please check and try again.';
const GENERIC = 'Something went wrong. Please try again.';

export type Query = Record<string, string | number | boolean | null | undefined>;

export type HttpOptions = {
  baseUrl: string;
  storage: TokenStorage;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

export type Tokens = { access_token: string; refresh_token: string };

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
    expiresAt: Number(claims.exp ?? 0),
  };
}

export function createHttp(options: HttpOptions) {
  const base = options.baseUrl.replace(/\/+$/, '');
  const send = options.fetch ?? fetch;
  const listeners = new Set<(event: AuthEvent, session: Session | null) => void>();
  let cached: Session | null | undefined;
  let refreshing: Promise<Session | null> | null = null;

  const emit = (event: AuthEvent, session: Session | null) =>
    listeners.forEach((listener) => listener(event, session));

  async function load(): Promise<Session | null> {
    if (cached !== undefined) return cached;
    const stored = await options.storage.getItem(STORE_KEY);
    try {
      cached = stored ? (JSON.parse(stored) as Session) : null;
    } catch {
      cached = null;
    }
    return cached;
  }

  async function save(tokens: Tokens, event: AuthEvent): Promise<Session> {
    const session = toSession(tokens);
    cached = session;
    await options.storage.setItem(STORE_KEY, JSON.stringify(session));
    emit(event, session);
    return session;
  }

  async function clear() {
    const had = await load();
    cached = null;
    await options.storage.removeItem(STORE_KEY);
    if (had) emit('SIGNED_OUT', null);
  }

  /** One request on the wire. Never throws. */
  async function exchange(method: string, url: string, body: unknown, token: string | null) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), options.timeoutMs ?? 15_000);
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
  function refresh(): Promise<Session | null> {
    refreshing ??= (async () => {
      const current = await load();
      if (!current) return null;
      const reply = await exchange('POST', `${base}/v1/auth/refresh`, { refresh_token: current.refresh_token }, null);
      if (reply.status === 200) return save(reply.data as Tokens, 'TOKEN_REFRESHED');
      // Only "no" ends the sign-in: without network it is kept.
      if (reply.status === 401 && cached?.refresh_token === current.refresh_token) await clear();
      return null;
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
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
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== null && value !== undefined && value !== '') search.set(key, String(value));
    }
    const url = `${base}${path}${search.size ? `?${search}` : ''}`;
    let token = signedIn ? await accessToken() : null;
    let reply = await exchange(method, url, body, token);
    if (reply.status === 401 && signedIn && token) {
      // `refresh` itself ends the sign-in when the server says so. A dropped
      // network must not.
      const fresh = await refresh();
      if (fresh && fresh.access_token !== token) {
        token = fresh.access_token;
        reply = await exchange(method, url, body, token);
        // A token just issued is refused: the sign-in really is over.
        if (reply.status === 401) await clear();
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
