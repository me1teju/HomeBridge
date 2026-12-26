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
  // "No internet", not "signed out": the server was never asked.
  assert.equal(error!.status, 0);
  assert.notEqual(await client.auth.getSession(), null);
});

// ---- found in review ----

/** A fetch whose refresh answers as told; everything else goes to the server. */
function refreshAnswers(status: number, body: string): typeof fetch {
  return (input, init) =>
    String(input).endsWith('/v1/auth/refresh') ? Promise.resolve(new Response(body, { status })) : fetch(input, init);
}

test('a refresh that fails for now is reported as that, not as signed out', async () => {
  const s = await server(() => [401, { error: 'Please sign in again.' }]);
  for (const [status, expected] of [[429, 429], [500, 500]]) {
    const storage = memoryStorage();
    const client = createClient({ baseUrl: s.url, storage, fetch: refreshAnswers(status, '{"error":"busy"}') });
    await client.auth.setSession({ access_token: jwt(-60), refresh_token: 'r1' });
    const { error } = await client.staff.me();
    assert.equal(error!.status, expected);
    assert.notEqual(await client.auth.getSession(), null);
  }
});

test('a refresh answered with something that is not tokens does not throw', async () => {
  const s = await server(() => [401, { error: 'Please sign in again.' }]);
  const client = createClient({ baseUrl: s.url, storage: memoryStorage(), fetch: refreshAnswers(200, '<html>portal</html>') });
  await client.auth.setSession({ access_token: jwt(-60), refresh_token: 'r1' });
  const { data, error } = await client.staff.me();
  assert.equal(data, null);
  assert.ok(error!.message);
  assert.notEqual(await client.auth.getSession(), null);
});

test('broken storage gives an error, not a crash', async () => {
  const broken: TokenStorage = {
    getItem: () => {
      throw new Error('keystore');
    },
    setItem: () => {},
    removeItem: () => {},
  };
  const { error } = await createClient({ baseUrl: 'http://127.0.0.1:1', storage: broken }).staff.me();
  assert.ok(error);
});

test('logging out while a refresh is on its way stays logged out', async () => {
  let release!: () => void;
  const waiting = new Promise<void>((done) => (release = done));
  const s = await server(async (r) => {
    if (r.path !== '/v1/auth/refresh') return [200, null];
    await waiting;
    return [200, { access_token: jwt(900), refresh_token: 'r2' }];
  });
  const storage = memoryStorage();
  const client = await signedIn(s.url, 600, storage);
  const refreshing = client.auth.refresh();
  await new Promise((done) => setTimeout(done, 20));
  await client.auth.signOut();
  release();
  await refreshing;
  assert.equal(await client.auth.getSession(), null);
});

test('a wrong phone clock does not cause a refresh on every request', async () => {
  const s = await server((r) => [200, r.path === '/v1/auth/refresh' ? { access_token: jwt(900), refresh_token: 'r2' } : null]);
  const client = createClient({ baseUrl: s.url, storage: memoryStorage() });
  // The token's own expiry looks long past to this phone, but it was just issued.
  await client.auth.setSession({ access_token: jwt(-3600), refresh_token: 'r1', expires_in: 900 });
  await client.staff.me();
  assert.equal(s.seen.filter((r) => r.path === '/v1/auth/refresh').length, 0);
});

test('the kiosk socket gives up on a silent connection and opens another', async () => {
  const sockets: any[] = [];
  class Silent {
    onopen?: () => void;
    onmessage?: (m: { data: string }) => void;
    onclose?: () => void;
    constructor() {
      sockets.push(this);
    }
    send() {}
    close() {} // a dead connection may never say it has closed
  }
  const client = createClient({ baseUrl: 'http://example.test', storage: memoryStorage(), WebSocket: Silent as any });
  await client.auth.setSession({ access_token: jwt(600), refresh_token: 'r' });
  const events: string[] = [];
  const stop = client.kiosk.watch('s1', (e) => events.push(e.type), { retryMs: 5, silenceMs: 40 });
  await new Promise((done) => setTimeout(done, 20));
  sockets[0].onmessage?.({ data: '{"type":"ping"}' });
  await new Promise((done) => setTimeout(done, 100));
  stop();
  assert.ok(sockets.length >= 2, 'reconnected after silence');
  assert.deepEqual(events, [], 'pings are not passed on');
});

test('a recharge repeated after a lost answer keeps its number', async () => {
  const answers: Reply[] = [[502, {}], [200, { ok: true }], [200, { ok: true }], [400, { error: 'No.' }], [200, { ok: true }]];
  const s = await server(() => answers.shift()!);
  const client = await signedIn(s.url, 600);
  const recharge = () => client.staff.rechargeByCard('student', 'A1B2C3D4', 100);
  for (let i = 0; i < 5; i++) await recharge();
  const numbers = s.seen.map((r) => r.body.request_id as string);
  assert.match(numbers[0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(numbers[1], numbers[0], 'no real answer: the same request again');
  assert.notEqual(numbers[2], numbers[1], 'it was answered: the next tap is new money');
  assert.notEqual(numbers[3], numbers[2]);
  assert.notEqual(numbers[4], numbers[3], 'a refusal is an answer too');
});

// A call ID can arrive from a link any web page or app may open (homebridge://call?id=…),
// so a value placed in a path must never change which address is asked.
test('a value that would change the address is refused, and nothing is sent', async () => {
  const s = await server(() => [200, null]);
  const client = await signedIn(s.url, 600);
  for (const id of ['../../auth/logout?', '..%2F..%2Fauth%2Flogout%3F', 'x/../../auth/logout#', 'a?b=1', '..', '', 'a\\..\\b']) {
    const { data, error } = await client.parent.answer(id);
    assert.equal(data, null, id);
    assert.equal(error?.status, 400, id);
  }
  assert.equal(s.seen.length, 0, s.seen.map((r) => r.path).join(" "));

  const ok = await client.parent.answer('3f2b8c1e-9a4d-4f6e-8b2a-1c5d7e9f0a12');
  assert.equal(ok.error, null);
  assert.equal(s.seen[0].path, '/v1/parent/calls/3f2b8c1e-9a4d-4f6e-8b2a-1c5d7e9f0a12/answer');
});

// Staff phones are shared: on a bad connection, "Log out" must not leave the person
// signed in while the app waits for the server.
test('log out forgets the session before the server answers', async () => {
  let release!: () => void;
  const waiting = new Promise<void>((done) => (release = done));
  const s = await server(async () => {
    await waiting;
    return [200, null];
  });
  const client = await signedIn(s.url, 600);
  const leaving = client.auth.signOut();
  await new Promise((done) => setTimeout(done, 30));
  const stillThere = await client.auth.getSession();
  release();
  await leaving;
  assert.equal(stillThere, null);
  assert.match(s.seen[0].auth ?? '', /^Bearer /);
});

test('logging out with an expired access token still ends the sign-in on the server', async () => {
  const fresh = jwt(900, 'fresh');
  const s = await server((r) => (r.path === '/v1/auth/refresh' ? [200, { access_token: fresh, refresh_token: 'r2' }] : [200, null]));
  const client = await signedIn(s.url, -60);
  await client.auth.signOut();
  assert.equal(s.seen.at(-1)!.path, '/v1/auth/logout');
  assert.equal(s.seen.at(-1)!.auth, `Bearer ${fresh}`);
  assert.equal(await client.auth.getSession(), null);
});
