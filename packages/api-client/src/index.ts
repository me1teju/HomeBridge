// The HomeBridge server, typed. Used by the parent, Campus, Super and web apps.
import { superApi } from './admin';
import { authApi } from './auth';
import { createHttp, type HttpOptions } from './http';
import { kioskApi, type SocketClass } from './kiosk';
import { parentApi } from './parent';
import { staffApi } from './staff';
import type { TokenStorage } from './types';

export type * from './types';
export type { NewStudent } from './staff';

export type ClientOptions = HttpOptions & { WebSocket?: SocketClass };

export function createClient(options: ClientOptions) {
  const http = createHttp(options);
  return {
    auth: authApi(http),
    parent: parentApi(http),
    staff: staffApi(http),
    super: superApi(http),
    kiosk: kioskApi(http, options.WebSocket),
  };
}

export type Client = ReturnType<typeof createClient>;

/** For tests and the browser preview: forgotten when the app closes. */
export function memoryStorage(): TokenStorage {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}
