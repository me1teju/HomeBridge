# @homebridge/api-client

The HomeBridge server as typed TypeScript, for the apps. No dependencies: `fetch` and `WebSocket`.

```ts
import { createClient } from '@homebridge/api-client';

const api = createClient({ baseUrl: process.env.EXPO_PUBLIC_API_URL!, storage: secureStorage });
const { data, error } = await api.auth.zoneLogin('MYP01', '123456');
if (error) show(error.message); // already written for people
```

- Every call answers `{ data, error }` and never throws.
- The access token is refreshed by itself; many requests share one refresh. The app is told (`api.auth.onChange`) when the sign-in ends. Without network the sign-in is kept.
- `api.kiosk.watch(sessionId, onEvent)` is the live connection for a kiosk.

`npm run typecheck`, `npm test`. An app uses it as `"@homebridge/api-client": "file:../../packages/api-client"`.
