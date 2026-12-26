// The call functions: start-call, answer-call, add-to-call, livekit-webhook,
// close-rooms. Real function code, scripted database, real LiveKit pass and
// signature code.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { AccessToken } from 'livekit-server-sdk';
import { dbError } from '../lib/fake-supabase.mjs';
import { call, loadFunction, signedIn, TEST_ENV } from '../lib/load-function.mjs';

const ROOM = 'hb-11111111-2222-3333-4444-555555555555';
const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
const rpcCalls = (sim) => sim.log.filter((l) => l.kind === 'rpc');
const rpcNames = (sim) => rpcCalls(sim).map((l) => l.name);
const roomCalls = (sim, name) => sim.log.filter((l) => l.kind === 'room' && l.name === name);

// ---------------------------------------------------------------- start-call

const startSim = (over = {}) => ({
  backend: {
    rpc: { kiosk_start_call: () => ({ call_id: 'c1', room: ROOM, call_type: 'video', slot: 1, contact_name: 'Amma' }) },
    table: { calls: () => ({ students: { full_name: 'Ravi Kumar' } }) },
    ...over,
  },
});
const startBody = { session_id: 's1', slot: 1, call_type: 'video' };

test('start-call: gives the kiosk a pass for this room only', async () => {
  const sim = startSim();
  const res = await call(await loadFunction('start-call', sim), startBody, { headers: signedIn });
  assert.equal(res.status, 200);
  const c = claims(res.body.token);
  assert.equal(c.sub, 'kiosk');
  assert.equal(c.name, 'Ravi Kumar');
  assert.equal(c.video.room, ROOM);
  assert.equal(c.video.roomJoin, true);
  assert.equal(c.video.canPublishData, false);
  assert.ok(!c.video.roomCreate && !c.video.roomAdmin, 'no room-management rights');
  // The database check runs as the kiosk itself, never with the server key.
  assert.equal(rpcCalls(sim)[0].who, 'caller');
});

test('start-call: refuses bad requests before touching the database', async () => {
  const sim = startSim();
  const fn = await loadFunction('start-call', sim);
  assert.equal((await call(fn, startBody)).status, 401, 'no login');
  assert.equal((await call(fn, { ...startBody, call_type: 'screen' }, { headers: signedIn })).status, 400);
  assert.equal((await call(fn, { ...startBody, slot: 6 }, { headers: signedIn })).status, 400);
  assert.equal((await call(fn, null, { method: 'GET' })).status, 405);
  assert.equal(sim.log.length, 0);
});

test('start-call: shows our own database message, hides any other error', async () => {
  const refused = (error) =>
    startSim({
      rpc: {
        kiosk_start_call: () => {
          throw error;
        },
      },
    });
  let fn = await loadFunction('start-call', refused(dbError('Not enough tokens for a video call.')));
  let res = await call(fn, startBody, { headers: signedIn });
  assert.deepEqual([res.status, res.body.error], [400, 'Not enough tokens for a video call.']);

  fn = await loadFunction('start-call', refused(dbError('relation "secret_table" does not exist', '42P01')));
  res = await call(fn, startBody, { headers: signedIn });
  assert.equal(res.body.error, 'Something went wrong. Please try again.');
});

// ---------------------------------------------------------------- answer-call

function answerSim({ status = 'ringing', people = () => [{ identity: 'kiosk' }], ring = 77, refuse } = {}) {
  return {
    backend: {
      rpc: {
        parent_answer_call: () => {
          if (refuse) throw dbError(refuse);
          return { room: ROOM, slot: 2, call_type: 'video', student_name: 'Ravi Kumar' };
        },
        call_parent_ring: () => ring,
      },
      table: {
        calls: () => ({ student_id: 'st1', status }),
        student_contacts: () => ({ contact_name: 'Amma' }),
      },
    },
    rooms: { listParticipants: people },
  };
}
const answer = async (sim) =>
  call(await loadFunction('answer-call', sim), { call_id: 'c1' }, { headers: signedIn });

test('answer-call: ringing call with the kiosk in the room → short pass naming the ring', async () => {
  const res = await answer(answerSim());
  assert.equal(res.status, 200);
  const c = claims(res.body.token);
  assert.equal(c.sub, 'parent-2-77');
  assert.equal(c.name, 'Amma');
  assert.equal(c.video.room, ROOM);
  assert.equal(c.video.canUpdateOwnMetadata, true);
  assert.ok(c.exp - c.nbf <= 15 * 60, `pass lasts ${c.exp - c.nbf}s, at most 15 minutes expected`);
});

test('answer-call: waits for a kiosk that is still connecting', async () => {
  let looks = 0;
  const sim = answerSim({ people: () => (++looks < 3 ? [] : [{ identity: 'kiosk' }]) });
  const res = await answer(sim);
  assert.equal(res.status, 200);
  assert.equal(looks, 3);
});

test('answer-call: no kiosk in the room → refused, no pass (about 10 s)', async () => {
  const sim = answerSim({
    people: () => {
      throw Object.assign(new Error('requested room does not exist'), { code: 'not_found' });
    },
  });
  const started = Date.now();
  const res = await answer(sim);
  assert.equal(res.status, 409);
  assert.equal(res.body.token, undefined);
  assert.match(res.body.error, /kiosk isn't connected/);
  const secs = (Date.now() - started) / 1000;
  assert.ok(secs >= 9 && secs < 15, `waited ${secs}s`);
});

test('answer-call: LiveKit cannot be asked → lets the parent in (by design, never blocks a real call)', async () => {
  const sim = answerSim({
    people: () => {
      throw Object.assign(new Error('fetch failed'), { code: 'unavailable' });
    },
  });
  assert.equal((await answer(sim)).status, 200);
});

test('answer-call: a connected (conference) call does not look in the room', async () => {
  const sim = answerSim({ status: 'connected' });
  assert.equal((await answer(sim)).status, 200);
  assert.equal(roomCalls(sim, 'listParticipants').length, 0);
});

test('answer-call: database refusal is passed to the app and no pass is made', async () => {
  const res = await answer(answerSim({ refuse: 'This call has already ended' }));
  assert.deepEqual([res.status, res.body], [400, { error: 'This call has already ended' }]);
});

// ---------------------------------------------------------------- add-to-call

test('add-to-call: checks the slot, then asks the database as the kiosk', async () => {
  const sim = { backend: { rpc: { kiosk_add_to_call: () => ({ slot: 3, contact_name: 'Nanna' }) } } };
  const fn = await loadFunction('add-to-call', sim);
  assert.equal((await call(fn, { call_id: 'c1', slot: 9 }, { headers: signedIn })).status, 400);
  assert.equal((await call(fn, { call_id: 'c1', slot: 3 })).status, 401);
  const ok = await call(fn, { call_id: 'c1', slot: 3 }, { headers: signedIn });
  assert.deepEqual([ok.status, ok.body.contact_name], [200, 'Nanna']);
  assert.equal(rpcCalls(sim)[0].who, 'caller');
});

// ---------------------------------------------------------------- livekit-webhook

async function sign(body, { key = TEST_ENV.LIVEKIT_API_KEY, secret = TEST_ENV.LIVEKIT_API_SECRET } = {}) {
  const at = new AccessToken(key, secret);
  at.sha256 = createHash('sha256').update(body).digest('base64');
  return at.toJwt();
}
function hookSim({ allowed = true, open = true, fail } = {}) {
  const ok = (name) => () => {
    if (fail === name) throw dbError('database is down', '57P01');
    return null;
  };
  return {
    backend: {
      rpc: {
        call_parent_joined: ok('call_parent_joined'),
        call_parent_allowed: () => allowed,
        call_kiosk_joined: ok('call_kiosk_joined'),
        call_participant_left: ok('call_participant_left'),
        call_room_finished: ok('call_room_finished'),
        call_is_open: () => open,
      },
    },
    rooms: { removeParticipant: () => {}, deleteRoom: () => {} },
  };
}
async function hook(sim, event, extra = {}) {
  const body = JSON.stringify({ event, room: { name: ROOM }, ...extra });
  const fn = await loadFunction('livekit-webhook', sim);
  return call(fn, null, { raw: body, headers: { Authorization: await sign(body) } });
}
const who = (identity, sid = 'PA_1') => ({ participant: { identity, sid } });

test('webhook: unsigned, wrongly signed and altered messages are refused', async () => {
  const sim = hookSim();
  const fn = await loadFunction('livekit-webhook', sim);
  const body = JSON.stringify({ event: 'room_finished', room: { name: ROOM } });
  assert.equal((await call(fn, null, { raw: body })).status, 401);
  const forged = await sign(body, { secret: 'another-secret-another-secret-1234' });
  assert.equal((await call(fn, null, { raw: body, headers: { Authorization: forged } })).status, 401);
  const good = await sign(body);
  const altered = body.replace('room_finished', 'participant_left');
  assert.equal((await call(fn, null, { raw: altered, headers: { Authorization: good } })).status, 401);
  assert.equal(sim.log.length, 0, 'nothing reached the database');
});

test('webhook: parent joined → billing is told the slot, ring and connection id', async () => {
  const sim = hookSim();
  const res = await hook(sim, 'participant_joined', who('parent-2-77', 'PA_abc'));
  assert.equal(res.status, 200);
  assert.deepEqual(rpcCalls(sim)[0].args, { p_room: ROOM, p_slot: 2, p_sid: 'PA_abc', p_ring: 77 });
  assert.equal(roomCalls(sim, 'removeParticipant').length, 0);
});

test('webhook: a parent who is not allowed (declined, missed, old pass) is removed', async () => {
  const sim = hookSim({ allowed: false });
  await hook(sim, 'participant_joined', who('parent-2'));
  assert.deepEqual(roomCalls(sim, 'removeParticipant')[0].args, [ROOM, 'parent-2']);
  assert.equal(rpcCalls(sim)[0].args.p_ring, null, 'old passes have no ring number');
});

test('webhook: anyone joining a finished call → the room is deleted', async () => {
  const sim = hookSim({ open: false });
  await hook(sim, 'participant_joined', who('kiosk'));
  assert.deepEqual(rpcNames(sim), ['call_kiosk_joined', 'call_is_open']);
  assert.equal(roomCalls(sim, 'deleteRoom').length, 1);
});

test('webhook: left and connection-aborted are both recorded, for parent and kiosk', async () => {
  for (const event of ['participant_left', 'participant_connection_aborted']) {
    const sim = hookSim();
    await hook(sim, event, who('parent-3-5', 'PA_p'));
    await hook(sim, event, who('kiosk', 'PA_k'));
    const args = rpcCalls(sim).map((l) => l.args);
    assert.deepEqual(args, [
      { p_room: ROOM, p_slot: 3, p_sid: 'PA_p' },
      { p_room: ROOM, p_slot: null, p_sid: 'PA_k' },
    ]);
  }
});

test('webhook: room finished, strangers and other rooms', async () => {
  let sim = hookSim();
  await hook(sim, 'room_finished');
  assert.deepEqual(rpcNames(sim), ['call_room_finished']);

  sim = hookSim();
  await hook(sim, 'participant_left', who('parent-9'));
  await hook(sim, 'participant_left', who('somebody'));
  assert.equal(sim.log.length, 0);

  sim = hookSim();
  const body = JSON.stringify({ event: 'room_finished', room: { name: 'other-app' } });
  const fn = await loadFunction('livekit-webhook', sim);
  const res = await call(fn, null, { raw: body, headers: { Authorization: await sign(body) } });
  assert.equal(res.body.ignored, true);
  assert.equal(sim.log.length, 0);
});

test('webhook: a database failure answers 500, so LiveKit sends it again', async () => {
  const res = await hook(hookSim({ fail: 'call_parent_joined' }), 'participant_joined', who('parent-1-1'));
  assert.equal(res.status, 500);
});

// ---------------------------------------------------------------- close-rooms

const SECRET = 'x'.repeat(40);
function closeSim({ secret = SECRET, failRoom } = {}) {
  const marked = [];
  return {
    marked,
    backend: {
      rpc: {
        internal_fn_secret: () => secret,
        rooms_to_close: () => [
          { call_id: 'a', room: 'hb-a' },
          { call_id: 'b', room: 'hb-b' },
        ],
        mark_room_closed: (args) => marked.push(args.p_call_id),
      },
    },
    rooms: {
      deleteRoom: (room) => {
        if (room === failRoom) throw new Error('LiveKit unavailable');
      },
    },
  };
}

test('close-rooms: only the database may call it', async () => {
  const sim = closeSim();
  const fn = await loadFunction('close-rooms', sim);
  assert.equal((await call(fn, {})).status, 403);
  assert.equal((await call(fn, {}, { headers: { 'x-internal-secret': 'guess' } })).status, 403);
  assert.deepEqual(sim.marked, []);
  const res = await call(fn, {}, { headers: { 'x-internal-secret': SECRET } });
  assert.deepEqual([res.body.closed, sim.marked], [2, ['a', 'b']]);
});

test('close-rooms: a too-short stored secret lets nobody in', async () => {
  const fn = await loadFunction('close-rooms', closeSim({ secret: 'short' }));
  assert.equal((await call(fn, {}, { headers: { 'x-internal-secret': 'short' } })).status, 403);
});

test('close-rooms: a room that fails to close is left to be tried again', async () => {
  const sim = closeSim({ failRoom: 'hb-a' });
  const fn = await loadFunction('close-rooms', sim);
  const res = await call(fn, {}, { headers: { 'x-internal-secret': SECRET } });
  assert.deepEqual([res.body.closed, sim.marked], [1, ['b']]);
});
