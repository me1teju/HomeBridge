// Parent app journeys and failures. The real app (browser build) in Chrome with
// a scripted stand-in for the server. Ringing while the app is closed, the lock
// screen and notifications are phone-only and cannot be tested here.
//
//   ./build-web.sh   then   node --test e2e/parent.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchChrome } from '../lib/chrome.mjs';
import { dbError } from '../lib/fake-supabase.mjs';
import { makeSession, startServer } from '../lib/sim-server.mjs';
import { PARENT_PORT } from './ports.mjs';

const require = createRequire(import.meta.url);
const icons = require('../../../apps/parent/node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/MaterialIcons.json');
const icon = (name) => String.fromCodePoint(icons[name]);
const webRoot = fileURLToPath(new URL('../.build/parent', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let chrome, server;
before(async () => {
  server = await startServer({ port: PARENT_PORT, webRoot });
  server.holdRtc = true; // the call server never answers, so "in a call" stays on screen
  chrome = await launchChrome();
});
after(async () => {
  await chrome?.close();
  await server?.close();
});

function world() {
  const w = {
    ringing: [], // answer for parent_ringing_calls
    deviceId: null, // the phone the server thinks is the active one
    answer: null, // set to replace answer-call
    livekitUrl: `ws://127.0.0.1:${PARENT_PORT}`,
    left: [],
    declined: [],
  };
  w.ring = () => (w.ringing = [{ call_id: 'c1', call_type: 'video', student_name: 'Ravi Kumar' }]);
  const login = makeSession('parent-1', { email: 'p@x.test' });
  w.handlers = {
    rpc: {
      parent_home: () => ({
        parent: { id: 'parent-1', name: 'Amma', phone: '+919000000001', active_device_id: w.deviceId },
        students: [{ student_id: 'st1', name: 'Ravi Kumar', my_name: 'Amma', slot: 1, is_blocked: false }],
        unread: 0,
      }),
      parent_claim_device: ({ p_device_id }) => {
        w.deviceId = p_device_id;
        return null;
      },
      parent_recent_calls: () => [],
      parent_ringing_calls: () => w.ringing,
      parent_leave_call: ({ p_call_id }) => (w.left.push(p_call_id), null),
      parent_decline_call: ({ p_call_id }) => (w.declined.push(p_call_id), (w.ringing = []), null),
      parent_call_me: () => ({ ok: true }),
    },
    fn: {
      'parent-login': ({ password }) =>
        password === 'right-password'
          ? { access_token: login.access_token, refresh_token: login.refresh_token }
          : { status: 401, body: { error: 'Wrong password entered.' } },
      'answer-call': (body) => {
        if (w.answer) return w.answer(body);
        w.ringing = [];
        return { call_id: body.call_id, room: 'hb-c1', slot: 1, call_type: 'video', student_name: 'Ravi Kumar', livekit_url: w.livekitUrl, token: 'x.y.z' };
      },
    },
  };
  return w;
}

async function start(t) {
  const w = world();
  server.state.handlers = w.handlers;
  server.log.length = 0;
  const phone = await chrome.newPhone(server.url);
  t.after(() => phone.close());
  // First start on a phone: pick a language.
  await phone.waitFor(/English/);
  await phone.tap('English');
  if (/Continue/.test(await phone.text())) await phone.tap('Continue');
  await phone.waitFor('Sign in');
  return { w, phone };
}
async function loggedIn(t) {
  const s = await start(t);
  await s.phone.type('9876543210', '9000000001');
  await s.phone.type('Password', 'right-password');
  await s.phone.tap('Sign in');
  await s.phone.waitFor('Hello, Amma');
  return s;
}
const count = (name) => server.calls(name).length;

test('P1 wrong password shows a plain message', async (t) => {
  const { phone } = await start(t);
  await phone.type('9876543210', '9000000001');
  await phone.type('Password', 'wrong-password');
  await phone.tap('Sign in');
  await phone.waitFor('Wrong password entered.');
});

test('P2 login claims this phone and shows the student, never any tokens', async (t) => {
  const { w, phone } = await loggedIn(t);
  await phone.waitFor('Ravi Kumar');
  assert.ok(w.deviceId, 'this phone was claimed');
  assert.doesNotMatch(await phone.text(), /token|balance/i);
});

test('P3 ringing call → Answer → call screen → End → server told, back home', async (t) => {
  const { w, phone } = await loggedIn(t);
  w.ring();
  await phone.waitFor('Ravi Kumar is calling');
  await phone.tap(icon('call'));
  await phone.waitFor(/Video call · 0:\d\d/);
  await phone.tap(icon('call-end'));
  await phone.waitFor('Hello, Amma');
  assert.deepEqual(w.left, ['c1']);
  assert.equal(count('answer-call'), 1);
});

test('P4 Decline on the home screen tells the server', async (t) => {
  const { w, phone } = await loggedIn(t);
  w.ring();
  await phone.waitFor('Ravi Kumar is calling');
  await phone.tap(icon('call-end'));
  await sleep(1000);
  assert.deepEqual(w.declined, ['c1']);
  assert.equal(count('answer-call'), 0);
});

test('P5 answering a call whose kiosk has gone → "Couldn\'t join", then home', async (t) => {
  const { w, phone } = await loggedIn(t);
  w.answer = () => ({ status: 409, body: { error: "The student's kiosk isn't connected. Please wait for them to call again." } });
  w.ring();
  await phone.waitFor('Ravi Kumar is calling');
  w.ringing = [];
  await phone.tap(icon('call'));
  await phone.waitFor("kiosk isn't connected");
  await phone.waitFor('Hello, Amma');
  assert.equal(w.left.length, 0);
});

test('P6 parent goes back while "Connecting…" → does not join later', async (t) => {
  const { w, phone } = await loggedIn(t);
  let release;
  w.answer = () =>
    new Promise((r) => (release = () => r({ call_id: 'c1', room: 'hb-c1', slot: 1, call_type: 'video', student_name: 'Ravi Kumar', livekit_url: w.livekitUrl, token: 'x.y.z' })));
  w.ring();
  await phone.waitFor('Ravi Kumar is calling');
  w.ringing = [];
  await phone.tap(icon('call'));
  await phone.waitFor('Connecting…');
  await phone.evaluate('history.back()');
  await phone.waitFor('Hello, Amma');
  release();
  await sleep(2000);
  assert.doesNotMatch(await phone.text(), /Video call ·/);
});

test('P7 "Ask Ravi to call me" reaches the server', async (t) => {
  const { phone } = await loggedIn(t);
  await phone.evaluate('0');
  await phone.waitFor('Ravi Kumar');
  const label = (await phone.text()).split('\n').find((l) => /call me/i.test(l));
  await phone.tap(label.trim());
  await sleep(1000);
  assert.equal(count('parent_call_me'), 1);
});

test('P8 logging in on another phone logs this one out', async (t) => {
  const { w, phone } = await loggedIn(t);
  w.deviceId = 'some-other-phone';
  await phone.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
  await phone.waitFor('You logged in on another phone');
});

test('P9 stays logged in after the app is restarted', async (t) => {
  const { phone } = await loggedIn(t);
  await phone.open(server.url);
  await phone.waitFor('Hello, Amma');
});

// The call server can't be reached from the parent's phone. The app shows
// "Call ended 0:00" (it never joined), and the student's kiosk keeps ringing.
test('P10 call server unreachable → the parent is told it could not connect', { todo: 'BUG: see TEST-REPORT' }, async (t) => {
  const { w, phone } = await loggedIn(t);
  w.livekitUrl = 'ws://127.0.0.1:1';
  w.ring();
  await phone.waitFor('Ravi Kumar is calling');
  w.ringing = [];
  await phone.tap(icon('call'));
  const seen = await phone.waitFor(/Call ended|Couldn't join/);
  assert.match(seen, /Couldn't join|internet|could not connect/i);
});
