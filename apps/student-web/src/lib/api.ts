import { createClient } from '@homebridge/api-client';

export const apiUrl = import.meta.env.VITE_API_URL || location.origin;
/** The kiosk's own sign-in stays in this browser (don't run it in incognito). */
export const api = createClient({ baseUrl: apiUrl, storage: localStorage });
export const appVersion = `web ${__APP_VERSION__}`;
