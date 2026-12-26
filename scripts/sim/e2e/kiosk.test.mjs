// Kiosk app journeys and failures. The real app (browser build) in Chrome, with
// a scripted stand-in for the server: each test decides what the server answers.
// The call's sound and video are not tested here (see e2e/live.test.mjs).
//
//   ./build-web.sh   then   node --test e2e/kiosk.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchChrome } from '../lib/chrome.mjs';
import { dbError } from '../lib/fake-supabase.mjs';
import { startServer } from '../lib/sim-server.mjs';
import { KIOSK_PORT } from './ports.mjs';

const require = createRequire(import.meta.url);
const icons = require('../../../apps/kiosk/node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/MaterialIcons.json');
const END_BUTTON = String.fromCodePoint(icons['call-end']); // the red button has no words, only a picture
const webRoot = fileURLToPath(new URL('../.build/kiosk', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, { timeout = 15000, what = 'condition' } = {}) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(100);
  }
}

let chrome, server;
before(async () => {
  server = await startServer({ port: KIOSK_PORT, webRoot });
  // The call server never answers, so the app stays in its "ringing" state.
  server.holdRtc = true;
  chrome = await launchChrome();
});
after(async () => {
  await chrome?.close();
  await server?.close();
});

// What the server "knows". Tests change it as the call goes on.
function world() {
  const w = {
    balance: 100,
    status: null, // answer for kiosk_call_status
    sessionError: null,
    startCall: null, // set to replace the answer of start-call
    endCall: null, // set to replace the answer of kiosk_end_call
    ended: [], // reasons the server accepted
  };
  const view = () => ({
    student: { code: 'MYP01260001', name: 'Ravi Kumar', balance: w.balance },
    prices: { video: 2.5, audio: 2, free: false },
    contacts: [
      { slot: 1, name: 'Amma', phone: '+919000000001' },
      { slot: 2, name: 'Nanna', phone: '+919000000002' },
    ],
    notifications: [],
    unread: 0,
  });
  w.ringing = (over = {}) => ({
    status: 'ringing',
    end_reason: null,
    ended_by: null,
    server_now: new Date().toISOString(),
    connected_at: null,
    ended_at: null,
    minutes_charged: 0,
    tokens_charged: 0,
    rate: 2.5,
    base_rate: 2.5,
    balance: w.balance,
    paid_until: null,
    can_pay_next_minute: true,
    participants: [{ slot: 1, name: 'Amma', state: 'ringing', invited_at: new Date().toISOString() }],
    ...over,
  });
  w.connected = (over = {}) =>
    w.ringing({
      status: 'connected',
      connected_at: new Date(Date.now() - 5000).toISOString(),
      minutes_charged: 1,
      tokens_charged: 2.5,
      paid_until: new Date(Date.now() + 55000).toISOString(),
      participants: [{ slot: 1, name: 'Amma', state: 'in_call', invited_at: new Date().toISOString() }],
      ...over,
    });
  w.over = (end_reason, over = {}) =>
    w.connected({
      status: 'ended',
      end_reason,
      ended_at: new Date().toISOString(),
      ...over,
    });
  w.finish = (reason) => {
    w.ended.push(reason);
    const was = w.status?.status;
    w.status = w.over(reason, was === 'ringing' ? { connected_at: null, tokens_charged: 0, status: reason === 'no_answer' ? 'missed' : 'ended' } : {});
  };
  w.handlers = {
    rpc: {
      kiosk_status: () => ({ paired: true, kiosk_id: 'k1', kiosk_name: 'Sim Kiosk', enabled: true, unlock_pin_hash: null, login_mode: 'id' }),
      kiosk_student_login: ({ p_student_code }) => {
        if (p_student_code.toUpperCase() !== 'MYP01260001') throw dbError('ID not found. Check the number on your ID card.');
        return { session_id: 's1', ...view() };
      },
      kiosk_session_view: () => {
        if (w.sessionError) throw dbError(w.sessionError);
        return view();
      },
      kiosk_student_logout: () => null,
      // Like the server, every answer carries the server's time right now.
      kiosk_call_status: () => w.status && { ...w.status, server_now: new Date().toISOString() },
      kiosk_end_call: (args) => (w.endCall ? w.endCall(args) : (w.finish(args.p_reason), null)),
    },
    fn: {
      'start-call': (body) => {
        if (w.startCall) return w.startCall(body);
        w.status = w.ringing();
        return {
          call_id: 'c1',
          room: 'hb-c1',
          call_type: body.call_type,
          contact_name: 'Amma',
          slot: body.slot,
          livekit_url: `ws://127.0.0.1:${KIOSK_PORT}`,
          token: 'x.y.z',
        };
      },
      'add-to-call': () => ({ status: 400, body: { error: 'Nanna is on another call right now. Please try again in a few minutes.' } }),
    },
  };
  return w;
}

// Opens a fresh kiosk and logs the student in.
async function loggedIn(t) {
  const w = world();
  server.state.handlers = w.handlers;
  server.state.down = false;
  server.log.length = 0;
  const phone = await chrome.newPhone(server.url);
  t.after(() => phone.close());
  await phone.waitFor('Type your student ID');
  await phone.type(null, 'MYP01260001');
  await phone.tap('Log in');
  await phone.waitFor('Hello, Ravi Kumar');
  return { w, phone };
}
const count = (name) => server.calls(name).length;

test('K1 login shows balance, prices and only the set contacts', async (t) => {
  const { phone } = await loggedIn(t);
  const screen = await phone.text();
  for (const s of ['ID: MYP01260001', '100', 'Amma', 'Nanna']) assert.ok(screen.includes(s), `missing ${s}`);
});

test('K2 unknown ID shows the server message and stays on login', async (t) => {
  server.state.handlers = world().handlers;
  const phone = await chrome.newPhone(server.url);
  t.after(() => phone.close());
  await phone.waitFor('Type your student ID');
  await phone.type(null, 'WRONG1');
  await phone.tap('Log in');
  await phone.waitFor('ID not found');
});

test('K3 call: ringing → connected → End → summary → home', async (t) => {
  const { w, phone } = await loggedIn(t);
  await phone.tap('Video', { nth: 0 });
  await phone.waitFor('Ringing…');
  w.status = w.connected();
  await phone.waitFor(/Video call · 0:\d\d/);
  await phone.tap(END_BUTTON);
  await phone.waitFor('Call ended');
  await phone.waitFor('Hello, Ravi Kumar');
  assert.deepEqual(w.ended, ['hung_up']);
  assert.equal(count('start-call'), 1);
});

test('K4 End keeps trying until the server hears it (weak Wi-Fi)', async (t) => {
  const { w, phone } = await loggedIn(t);
  let tries = 0;
  w.endCall = (args) => {
    if (++tries < 3) throw Object.assign(new Error('network'), { status: 500 });
    w.finish(args.p_reason);
    return null;
  };
  await phone.tap('Video', { nth: 0 });
  await phone.waitFor('Ringing…');
  await phone.tap(END_BUTTON);
  await until(() => w.ended.length === 1, { what: 'the End to reach the server' });
  assert.equal(tries, 3);
});

test('K5 End pressed while offline reaches the server when the internet is back', async (t) => {
  const { w, phone } = await loggedIn(t);
  await phone.tap('Video', { nth: 0 });
  await phone.waitFor('Ringing…');
  await phone.offline(true);
  await phone.tap(END_BUTTON);
  await phone.waitFor('Hello, Ravi Kumar'); // the student is not stuck on the call screen
  await sleep(2500);
  assert.equal(w.ended.length, 0);
  await phone.offline(false);
  await until(() => w.ended.length === 1, { timeout: 45000, what: 'the End after reconnecting' });
});

test('K6 End reply lost but the server did end it → stops asking', async (t) => {
  const { w, phone } = await loggedIn(t);
  // The server ends the call, but its answer is an error on the way back.
  w.endCall = (args) => {
    w.finish(args.p_reason);
    throw Object.assign(new Error('bad gateway'), { status: 502 });
  };
  await phone.tap('Video', { nth: 0 });
  await phone.waitFor('Ringing…');
  await phone.tap(END_BUTTON);
  await sleep(5000);
  assert.equal(count('kiosk_end_call'), 1);
});

test('K7 "Can\'t call right now" → the 2-minute logout still counts', async (t) => {
  const { w, phone } = await loggedIn(t);
  w.startCall = () => ({ status: 400, body: { error: 'Not enough tokens for a video call.' } });
  await phone.tap('Video', { nth: 0 });
  await phone.waitFor("Can't call right now");
  await phone.waitFor('Not enough tokens for a video call.');
  await phone.skip(121);
  await phone.waitFor('You were logged out because nobody touched the screen');
});

test('K8 student leaves before the call has started → the late call is ended', async (t) => {
  const { w, phone } = await loggedIn(t);
  let release;
  w.startCall = () =>
    new Promise((r) => (release = () => r({ call_id: 'late', room: 'hb-late', call_type: 'video', contact_name: 'Amma', slot: 1, livekit_url: `ws://127.0.0.1:${KIOSK_PORT}`, token: 'x' })));
  await phone.tap('Video', { nth: 0 });
  await phone.waitFor('Starting the call…');
  await phone.evaluate('history.back()');
  await phone.waitFor('Your contacts');
  w.status = w.ringing();
  release();
  await until(() => count('kiosk_end_call') === 1, { what: 'the late call to be ended' });
  assert.deepEqual(server.calls('kiosk_end_call')[0].args, { p_call_id: 'late', p_reason: 'hung_up' });
});

test('K9 nobody answers for 45 s → "No answer"', async (t) => {
  const { w, phone } = await loggedIn(t);
  await phone.tap('Video', { nth: 0 });
  await phone.waitFor('Ringing…');
  await phone.skip(46);
  await phone.waitFor('No answer');
  assert.deepEqual(w.ended, ['no_answer']);
});

test('K10 balance used up → the kiosk hangs up at the paid time', async (t) => {
  const { w, phone } = await loggedIn(t);
  await phone.tap('Video', { nth: 0 });
  await phone.waitFor('Ringing…');
  w.status = w.connected({ balance: 0, can_pay_next_minute: false, paid_until: new Date(Date.now() + 3000).toISOString() });
  await phone.waitFor('No tokens left');
  await phone.waitFor('Call ended: no tokens left');
  assert.deepEqual(w.ended, ['no_balance']);
});

for (const [id, reason, shown] of [
  ['K11', 'declined', 'Amma is busy right now'],
  ['K12', 'parent_left', 'Amma ended the call'],
]) {
  test(`${id} family ${reason} → "${shown}", then home by itself`, async (t) => {
    const { w, phone } = await loggedIn(t);
    await phone.tap('Video', { nth: 0 });
    await phone.waitFor('Ringing…');
    w.status = w.over(reason, { ended_by: 'Amma' });
    await phone.waitFor(shown);
    await phone.waitFor('Your contacts', { timeout: 8000 });
    assert.equal(count('kiosk_end_call'), 0, 'the server already ended it');
  });
}

test('K13 "Still there?" then logout after 2 minutes without a touch', async (t) => {
  const { phone } = await loggedIn(t);
  await phone.skip(108);
  await phone.waitFor('Still there?');
  await phone.skip(15);
  await phone.waitFor('You were logged out because nobody touched the screen');
  assert.equal(server.calls('kiosk_student_logout')[0].args.p_reason, 'timeout');
});

test('K14 no automatic logout during a call', async (t) => {
  const { w, phone } = await loggedIn(t);
  await phone.tap('Video', { nth: 0 });
  await phone.waitFor('Ringing…');
  w.status = w.connected();
  await phone.waitFor(/Video call ·/);
  await phone.skip(600);
  await sleep(2500);
  assert.match(await phone.text(), /Video call ·/);
  assert.equal(count('kiosk_student_logout'), 0);
});

test('K15 ID used on another kiosk → back to login with the reason', async (t) => {
  const { w, phone } = await loggedIn(t);
  w.sessionError = 'Session ended: your ID was just used to log in at another kiosk.';
  await phone.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
  await phone.waitFor('just used to log in at another kiosk');
});

test('K16 double tap starts only one call', async (t) => {
  const { phone } = await loggedIn(t);
  await phone.evaluate('0');
  await Promise.all([phone.tap('Video', { nth: 0 }), phone.tap('Video', { nth: 0 })]).catch(() => {});
  await phone.waitFor('Ringing…');
  await sleep(1500);
  assert.equal(count('start-call'), 1);
});

test('K17 internet drops during a call: the screen stays and recovers', async (t) => {
  const { w, phone } = await loggedIn(t);
  await phone.tap('Video', { nth: 0 });
  await phone.waitFor('Ringing…');
  w.status = w.connected();
  await phone.waitFor(/Video call ·/);
  await phone.offline(true);
  await sleep(6000);
  assert.match(await phone.text(), /Video call ·/);
  assert.equal(w.ended.length, 0);
  await phone.offline(false);
  w.status = w.over('parent_left', { ended_by: 'Amma' });
  await phone.waitFor('Amma ended the call');
});

test('K18 "Add person" refused → the server message is shown, the call goes on', async (t) => {
  const { w, phone } = await loggedIn(t);
  await phone.tap('Video', { nth: 0 });
  await phone.waitFor('Ringing…');
  w.status = w.connected();
  await phone.waitFor(/Video call ·/);
  await phone.tap('+ Add person');
  await phone.tap('Call');
  await phone.waitFor('Nanna is on another call right now');
  assert.deepEqual(server.calls('add-to-call')[0].args, { call_id: 'c1', slot: 2 });
  assert.equal(w.ended.length, 0);
});

// The call server can't be reached from the kiosk (its internet, or a firewall
// that blocks calls). The kiosk ends the call with no reason given. The family's
// phone has already rung, so they also get a "missed call".
for (const [id, label, url] of [
  ['K19', 'refuses the connection', 'ws://127.0.0.1:1'],
  ['K20', 'never answers (about 15 s)', `ws://127.0.0.1:${KIOSK_PORT}`],
]) {
  test(`${id} call server ${label} → the student is told it was a connection problem`, { todo: 'BUG: see TEST-REPORT' }, async (t) => {
    const { w, phone } = await loggedIn(t);
    w.startCall = (body) => {
      w.status = w.ringing();
      return { call_id: 'c1', room: 'hb-c1', call_type: body.call_type, contact_name: 'Amma', slot: 1, livekit_url: url, token: 'x.y.z' };
    };
    await phone.tap('Video', { nth: 0 });
    await phone.waitFor('Call ended', { timeout: 30000 });
    assert.match(await phone.text(), /internet|connect/i);
  });
}
