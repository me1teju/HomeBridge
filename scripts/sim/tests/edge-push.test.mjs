// The push function (rings phones). Google and Apple are answered by a fake
// fetch; the signing code is real, with throwaway keys made for each run.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { call, loadFunction } from '../lib/load-function.mjs';

const SECRET = 'y'.repeat(40);
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const b64 = (s) => Buffer.from(s).toString('base64');
const FIREBASE = b64(JSON.stringify({ project_id: 'p1', client_email: 'x@p1.test', private_key: rsa }));
const APNS = { APNS_KEY_P8_B64: b64(ec), APNS_KEY_ID: 'KID', APNS_TEAM_ID: 'TEAM' };

// Replaces the internet: records what would have been sent.
function fakeNet(t, { fcm = () => new Response('{}'), apns = () => new Response('') } = {}) {
  const sent = { fcm: [], apns: [], other: [] };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    url = String(url);
    if (url.includes('oauth2.googleapis.com'))
      return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
    if (url.includes('fcm.googleapis.com')) {
      const message = JSON.parse(init.body).message;
      sent.fcm.push(message);
      return fcm(message);
    }
    if (url.includes('push.apple.com')) {
      sent.apns.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return apns();
    }
    sent.other.push(url);
    return new Response('', { status: 599 });
  });
  return sent;
}

function pushSim({ rpc = {}, env = {} } = {}) {
  const updates = [];
  return {
    updates,
    env: { FIREBASE_SERVICE_ACCOUNT_B64: FIREBASE, ...env },
    backend: {
      rpc: { internal_fn_secret: () => SECRET, ...rpc },
      table: { parents: (q) => updates.push(q) },
    },
  };
}
const push = async (sim, kind, id = 'x1', secret = SECRET) =>
  call(await loadFunction('push', sim), { kind, id }, { headers: { 'x-internal-secret': secret } });

const ringData = { token: 'fcm-1', call_id: 'c1', call_type: 'video', student_name: 'Ravi', voip: null };

test('push: refuses anyone who is not the database', async (t) => {
  const sent = fakeNet(t);
  const sim = pushSim();
  assert.equal((await push(sim, 'incoming_call', 'x', 'wrong-secret')).status, 403);
  assert.equal(sent.fcm.length + sent.apns.length, 0);
});

test('push: does nothing until Firebase is set up', async (t) => {
  fakeNet(t);
  const sim = pushSim({ env: { FIREBASE_SERVICE_ACCOUNT_B64: '' } });
  assert.match((await push(sim, 'incoming_call')).body.skipped, /Firebase/);
});

test('push: incoming call → high priority data message that expires after 60 s', async (t) => {
  const sent = fakeNet(t);
  const sim = pushSim({ rpc: { claim_incoming_call_push: () => ringData } });
  assert.deepEqual((await push(sim, 'incoming_call')).body, { ok: true, sent: 1 });
  assert.equal(sent.fcm[0].token, 'fcm-1');
  assert.deepEqual(sent.fcm[0].android, { priority: 'HIGH', ttl: '60s' });
  assert.equal(sent.fcm[0].notification, undefined, 'data only, so the app draws the ringing screen');
  assert.equal(sent.fcm[0].data.type, 'incoming_call');
});

test('push: an already-claimed push is not sent twice', async (t) => {
  const sent = fakeNet(t);
  const sim = pushSim({ rpc: { claim_incoming_call_push: () => null } });
  assert.deepEqual((await push(sim, 'incoming_call')).body, { ok: true, sent: 0 });
  assert.equal(sent.fcm.length, 0);
});

test('push: a dead phone address is forgotten', async (t) => {
  fakeNet(t, { fcm: () => new Response('{"error":{"status":"UNREGISTERED"}}', { status: 404 }) });
  const sim = pushSim({ rpc: { claim_incoming_call_push: () => ringData } });
  assert.equal((await push(sim, 'incoming_call')).body.sent, 0);
  assert.deepEqual(sim.updates[0].update, { push_token: null });
  assert.deepEqual(sim.updates[0].filters, [['eq', 'push_token', 'fcm-1']]);
});

test('push: an iPhone with a VoIP address rings through Apple', async (t) => {
  const sent = fakeNet(t);
  const sim = pushSim({ env: APNS, rpc: { claim_incoming_call_push: () => ({ ...ringData, voip: 'abc123' }) } });
  assert.equal((await push(sim, 'incoming_call')).body.via, 'apns');
  assert.equal(sent.fcm.length, 0);
  assert.equal(sent.apns[0].url, 'https://api.push.apple.com/3/device/abc123');
  assert.equal(sent.apns[0].headers['apns-push-type'], 'voip');
  assert.equal(sent.apns[0].headers['apns-topic'], 'com.hellobheta.parent.voip');
  assert.equal(sent.apns[0].headers['apns-expiration'], '0');
});

test('push: without Apple keys an iPhone falls back to Firebase', async (t) => {
  const sent = fakeNet(t);
  const sim = pushSim({ rpc: { claim_incoming_call_push: () => ({ ...ringData, voip: 'abc123' }) } });
  await push(sim, 'incoming_call');
  assert.deepEqual([sent.fcm.length, sent.apns.length], [1, 0]);
});

test('push: stop-ringing goes to every phone, with a wake-up for iPhones only', async (t) => {
  const sent = fakeNet(t);
  const sim = pushSim({
    rpc: { claim_call_end_push: () => ({ tokens: ['a', 'b'], ios_tokens: ['b'], call_id: 'c1', status: 'missed' }) },
  });
  assert.equal((await push(sim, 'call_update')).body.sent, 2);
  assert.deepEqual(sent.fcm.map((m) => [m.token, !!m.apns]), [
    ['a', false],
    ['b', true],
  ]);
});

test('push: notices are sent for missed calls only', async (t) => {
  const sent = fakeNet(t);
  let kind = 'low_balance';
  const sim = pushSim({ rpc: { claim_notice_push: () => ({ kind, token: 'a', student_name: 'Ravi' }) } });
  assert.equal((await push(sim, 'notice')).body.sent, 0);
  kind = 'missed_call';
  assert.equal((await push(sim, 'notice')).body.sent, 1);
  assert.equal(sent.fcm[0].notification.title, 'Missed call from Ravi');
});

test('push: unknown kind is refused', async (t) => {
  fakeNet(t);
  assert.equal((await push(pushSim(), 'something')).status, 400);
});
