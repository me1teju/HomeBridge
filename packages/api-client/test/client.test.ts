import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';

import { createClient, memoryStorage, type AuthEvent, type TokenStorage } from '../src/index';

type Request = { method: string; path: string; auth?: string; body: any };
type Reply = [number, unknown];

const servers: { close: () => void }[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

/** A fake server; `answer` decides each reply and every request is recorded. */
async function server(answer: (r: Request) => Reply | Promise<Reply>) {
  const seen: Request[] = [];
  const s = createServer((req: IncomingMessage, res: ServerResponse) => {
    let text = '';
    req.on('data', (chunk) => (text += chunk));
    req.on('end', async () => {
      const request = { method: req.method!, path: req.url!, auth: req.headers.authorization, body: text ? JSON.parse(text) : undefined };
      seen.push(request);
      const [status, body] = await answer(request);
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  servers.push(s);
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen };
}

/** An access token whose payload says who and until when (the client only reads it). */
function jwt(secondsLeft: number, name = 'a') {
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + secondsLeft;
  return `${part({ alg: 'HS256' })}.${part({ sub: 'user-1', kind: 'zone', aal: 'aal1', exp, name })}.sig`;
}

async function signedIn(url: string, secondsLeft: number, storage: TokenStorage = memoryStorage()) {
  const client = createClient({ baseUrl: url, storage });
  await client.auth.setSession({ access_token: jwt(secondsLeft, 'old'), refresh_token: 'r1' });
  return client;
}

test('a request carries the access token and returns the data', async () => {
  const s = await server(() => [200, [{ id: 'x' }]]);
  const client = await signedIn(s.url, 600);
  const { data, error } = await client.staff.students({ q: 'Ra vi', limit: 8 });
  assert.equal(error, null);
  assert.deepEqual(data, [{ id: 'x' }]);
  assert.match(s.seen[0].auth!, /^Bearer /);
  assert.equal(s.seen[0].path, '/v1/staff/students?q=Ra+vi&limit=8');
});

test('a refusal becomes an error with the server’s words', async () => {
  const s = await server(() => [400, { error: 'Campus not found', code: 'x' }]);
  const client = await signedIn(s.url, 600);
  const { data, error } = await client.staff.blockStudent('s1', true, 'late');
  assert.equal(data, null);
  assert.deepEqual(error, { message: 'Campus not found', status: 400, code: 'x' });
  assert.deepEqual(s.seen[0].body, { blocked: true, reason: 'late' });
});

test('an expiring token is refreshed once for many requests at the same moment', async () => {
  const s = await server(async (r) => {
    if (r.path === '/v1/auth/refresh') {
      await new Promise((done) => setTimeout(done, 30));
      return [200, { access_token: jwt(900, 'new'), refresh_token: 'r2' }];
    }
    return [200, null];
  });
  const client = await signedIn(s.url, 5);
  await Promise.all([client.staff.me(), client.staff.operators(), client.staff.kiosks()]);
  assert.equal(s.seen.filter((r) => r.path === '/v1/auth/refresh').length, 1);
  assert.equal(new Set(s.seen.filter((r) => r.auth).map((r) => r.auth)).size, 1);
});

test('a 401 refreshes and tries once more', async () => {
  let refused = false;
  const s = await server((r) => {
    if (r.path === '/v1/auth/refresh') return [200, { access_token: jwt(900, 'new'), refresh_token: 'r2' }];
    if (!refused) {
      refused = true;
      return [401, { error: 'Please sign in again.' }];
    }
    return [200, { id: 'me' }];
  });
  const client = await signedIn(s.url, 600);
  const { data } = await client.staff.me();
  assert.deepEqual(data, { id: 'me' });
});

test('when the sign-in has ended the session is forgotten and the app is told', async () => {
  const s = await server(() => [401, { error: 'Please sign in again.' }]);
  const storage = memoryStorage();
  const client = await signedIn(s.url, 600, storage);
  const events: AuthEvent[] = [];
  client.auth.onChange((event) => events.push(event));
  const { error } = await client.staff.me();
  assert.equal(error!.status, 401);
  assert.equal(await client.auth.getSession(), null);
  assert.deepEqual(events, ['SIGNED_OUT']);
});

test('no network keeps the sign-in', async () => {
  const storage = memoryStorage();
  const client = await signedIn('http://127.0.0.1:1', 5, storage);
  const { error } = await client.staff.me();
  assert.equal(error!.status, 0);
  assert.match(error!.message, /internet/);
  assert.notEqual(await client.auth.getSession(), null);
});

test('logging in stores the session and says who it is', async () => {
  const s = await server(() => [200, { access_token: jwt(900), refresh_token: 'r' }]);
  const storage = memoryStorage();
  const client = createClient({ baseUrl: s.url, storage });
  const events: AuthEvent[] = [];
  client.auth.onChange((event) => events.push(event));
  const { error } = await client.auth.zoneLogin('MYP01', '123456');
  assert.equal(error, null);
  const session = await client.auth.getSession();
  assert.equal(session!.userId, 'user-1');
  assert.equal(session!.kind, 'zone');
  assert.equal(session!.aal, 'aal1');
  assert.deepEqual(events, ['SIGNED_IN']);
  assert.equal(s.seen[0].auth, undefined, 'no token sent when logging in');
  // A second client on the same storage is already signed in.
  assert.notEqual(await createClient({ baseUrl: s.url, storage }).auth.getSession(), null);
});

test('log out tells the server and forgets the session', async () => {
  const s = await server(() => [200, null]);
  const client = await signedIn(s.url, 600);
  await client.auth.signOut();
  assert.equal(s.seen[0].path, '/v1/auth/logout');
  assert.equal(await client.auth.getSession(), null);
});

test('the kiosk socket signs in first, passes events on and reconnects', async () => {
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    sent: string[] = [];
    onopen?: () => void;
    onmessage?: (m: { data: string }) => void;
    onclose?: () => void;
    closed = false;
    constructor(public url: string) {
      sockets.push(this);
      setTimeout(() => this.onopen?.(), 0);
    }
    send(text: string) {
      this.sent.push(text);
    }
    close() {
      this.closed = true;
      this.onclose?.();
    }
  }
  const client = createClient({ baseUrl: 'http://example.test', storage: memoryStorage(), WebSocket: FakeSocket as any });
  await client.auth.setSession({ access_token: jwt(600), refresh_token: 'r' });
  const events: string[] = [];
  const stop = client.kiosk.watch('s1', (e) => events.push(e.type), { retryMs: 5 });
  const wait = () => new Promise((done) => setTimeout(done, 20));
  await wait();
  assert.equal(sockets[0].url, 'ws://example.test/v1/ws/kiosk/s1');
  assert.ok(JSON.parse(sockets[0].sent[0]).token, 'the token is the first message');
  sockets[0].onmessage?.({ data: '{"type":"notice"}' });
  sockets[0].onclose?.();
  await wait();
  assert.equal(sockets.length, 2, 'reconnected');
  sockets[1].onmessage?.({ data: '{"type":"session_ended"}' });
  sockets[1].onclose?.();
  await wait();
  assert.equal(sockets.length, 2, 'no reconnect after the session ended');
  stop();
  assert.deepEqual(events, ['notice', 'session_ended']);
});

test('a 401 while the network drops during the refresh keeps the sign-in', async () => {
  let drop = false;
  const s = await server((r) => [401, { error: 'Please sign in again.' }]);
  const storage = memoryStorage();
  const failingRefresh: typeof fetch = (input, init) =>
    String(input).endsWith('/v1/auth/refresh') && drop ? Promise.reject(new Error('offline')) : fetch(input, init);
  const client = createClient({ baseUrl: s.url, storage, fetch: failingRefresh });
  await client.auth.setSession({ access_token: jwt(600), refresh_token: 'r1' });
  drop = true;
  const { error } = await client.staff.me();
  assert.equal(error!.status, 401);
  assert.notEqual(await client.auth.getSession(), null);
});
