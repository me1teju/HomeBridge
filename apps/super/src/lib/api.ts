import { createClient } from '@homebridge/api-client';
import { secureStorage } from './secureStorage';

// The HomeBridge server (packages/api-client). Public values only (from apps/super/.env); no
// secret goes in an app. The client keeps the login in `secureStorage` until "Log out" is
// pressed, and renews it by itself.
const url = process.env.EXPO_PUBLIC_API_URL;

if (!url) {
  throw new Error('The server address (EXPO_PUBLIC_API_URL) is missing from apps/super/.env');
}

export const api = createClient({ baseUrl: url, storage: secureStorage });
