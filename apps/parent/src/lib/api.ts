import { createClient } from '@homebridge/api-client';
import { secureStorage } from './secureStorage';

// Public values only (from apps/parent/.env). Secret keys never go in an app.
const url = process.env.EXPO_PUBLIC_API_URL;

if (!url) {
  throw new Error('EXPO_PUBLIC_API_URL is missing from apps/parent/.env');
}

// Also used by the iPhone's native "left the call" message when the app is swiped away.
export const apiUrl = url.replace(/\/+$/, '');

// The login is remembered on this phone until "Log out" (or a login on another phone).
// The client renews it by itself when a request needs it.
export const api = createClient({ baseUrl: apiUrl, storage: secureStorage });
