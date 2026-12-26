import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCall } from '../src/lib/call.ts';
import { endView, peopleView } from '../src/lib/callRules.ts';
import type { CallStatus } from '../src/lib/types.ts';
import { clockAt, ok, refused, settle } from './fakes.ts';

const status = (over: Partial<CallStatus> = {}): CallStatus => ({
  status: 'ringing',
  end_reason: null,
  ended_by: null,
  server_now: new Date(1_000_000).toISOString(),
  connected_at: null,
  ended_at: null,
  minutes_charged: 0,
  tokens_charged: 0,
  rate: 2.5,
  base_rate: 2.5,
  balance: 100,
  paid_until: null,
  can_pay_next_minute: true,
  participants: [{ slot: 1, name: 'Amma', state: 'ringing', invited_at: '' }],
  ...over,
});

function setup() {
  const clock = clockAt();
  const server = {
    status: status(),
    startError: null as string | null,
    hold: null as Promise<void> | null,
    endFails: [] as number[], // HTTP statuses the next End requests answer
    statusHeld: [] as ((reply: CallStatus) => void)[],
    holdStatus: false,
  };
  const ended: string[] = [];
  const call = createCall({
    sessionId: 's1',
    slot: 1,
    type: 'video',
    now: clock.now,
    sleep: () => Promise.resolve(),
    api: {
      startCall: async () => {
        await server.hold;
        return server.startError
          ? refused(server.startError)
          : ok({ call_id: 'c1', contact_name: 'Amma', call_type: 'video', livekit_url: 'ws://lk', token: 't' });
      },
      callStatus: () => {
        const reply = (from: CallStatus) => ({ data: { ...from, server_now: new Date(clock.now()).toISOString() }, error: null });
        if (server.holdStatus) return new Promise<any>((done) => server.statusHeld.push((r) => done(reply(r))));
        return Promise.resolve(reply(server.status));
      },
      endCall: (_id: string, reason: string) => {
        ended.push(reason);
        const fail = server.endFails.shift();
        if (fail !== undefined) return refused('No internet connection.', fail);
        server.status = status({ status: 'ended', end_reason: reason });
        return ok(null);
      },
      addToCall: (_id: string, slot: number) => (slot === 2 ? ok({}) : refused('That call is full.')),
    },
  });
  const wait = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      clock.pass(1);
      call.tick();
      await settle();
    }
  };
  return { call, server, ended, wait, clock };
}

test('the server reason is shown when a call cannot start', async () => {
  const { call, server, ended } = setup();
  server.startError = 'Not enough tokens for a video call.';
  await call.start();
  assert.equal(call.state().phase, 'error');
  assert.equal(call.state().error, 'Not enough tokens for a video call.');
  call.dispose();
  assert.deepEqual(ended, []);
});

test('nobody answering for 45 seconds ends the call', async () => {
  const { call, ended, wait } = setup();
  await call.start();
  await wait(45);
  assert.deepEqual(ended, []);
  await wait(3);
  assert.deepEqual(ended, ['no_answer']);
  assert.equal(call.state().phase, 'over');
});

test('when the paid minutes run out the call ends', async () => {
  const { call, server, ended, wait, clock } = setup();
  await call.start();
  server.status = status({
    status: 'connected',
    connected_at: new Date(clock.now()).toISOString(),
    paid_until: new Date(clock.now() + 60_000).toISOString(),
    can_pay_next_minute: false,
  });
  await wait(58);
  assert.deepEqual(ended, []);
  await wait(5);
  assert.deepEqual(ended, ['no_balance']);
});

test('leaving while the call is still starting ends it', async () => {
  const { call, server, ended } = setup();
  let release!: () => void;
  server.hold = new Promise((done) => (release = done));
  const starting = call.start();
  call.dispose();
  release();
  await starting;
  await settle();
  assert.deepEqual(ended, ['hung_up']);
});

test('leaving a running call ends it, once', async () => {
  const { call, ended } = setup();
  await call.start();
  await call.hangUp();
  await call.hangUp();
  call.dispose();
  assert.deepEqual(ended, ['hung_up']);
});

test('adding a person shows why it was refused', async () => {
  const { call } = setup();
  await call.start();
  assert.equal(await call.add(3), 'That call is full.');
  assert.equal(await call.add(2), null);
});

test('who can still be added', () => {
  const contacts = [1, 2, 3, 4].map((slot) => ({ slot: slot as 1, name: `C${slot}` }));
  const person = (slot: number, state: 'ringing' | 'in_call' | 'left') => ({ slot, name: `C${slot}`, state, invited_at: '' });
  const two = peopleView([person(1, 'in_call'), person(2, 'left')], contacts);
  assert.deepEqual([two.conference, two.full, two.addable.map((c) => c.slot)], [true, false, [2, 3, 4]]);
  const full = peopleView([person(1, 'in_call'), person(2, 'in_call'), person(3, 'ringing')], contacts);
  assert.deepEqual([full.full, full.addable], [true, []]);
});

test('what the end screen says', () => {
  const at = (s: number) => new Date(s * 1000).toISOString();
  const over = (end_reason: string, extra: Partial<CallStatus> = {}) =>
    endView(status({ status: 'ended', end_reason, ...extra }), { contactName: 'Amma', lost: null, now: 100_000 });
  assert.deepEqual(over('hung_up', { connected_at: at(0), ended_at: at(95), tokens_charged: 5, balance: 95 }), {
    title: 'Call ended',
    detail: 'You talked for 1:35 · 5 tokens used',
    balance: 'Balance: 95 tokens',
    studentEnded: true,
  });
  assert.equal(over('declined').title, 'Amma is busy right now');
  assert.equal(over('declined').detail, 'No tokens used.');
  assert.equal(over('parent_left', { ended_by: 'Nanna' }).title, 'Nanna ended the call');
  assert.equal(over('no_balance').title, 'Call ended: no tokens left');
  assert.equal(over('something_new').title, 'Call ended');
  const lost = endView(status({ status: 'ended', end_reason: 'parent_left' }), {
    contactName: 'Amma',
    lost: { names: ['Amma', 'Nanna'], at: 90_000 },
    now: 100_000,
  });
  assert.equal(lost.title, "Amma and Nanna's connection was lost");
});

test('if this kiosk cannot join the call, it ends at once and says why', async () => {
  const { call, ended, wait } = setup();
  await call.start();
  await call.mediaFailed('Could not connect the call.');
  await call.mediaFailed('again');
  await wait(3);
  assert.deepEqual(ended, ['hung_up']);
  assert.deepEqual([call.state().phase, call.state().error], ['error', 'Could not connect the call.']);
});

// ---- found in review ----

test('a failed End is tried again until the server has it', async () => {
  const { call, server, ended } = setup();
  await call.start();
  server.endFails = [0, 500, 429];
  const ending = call.hangUp();
  assert.equal(call.state().phase, 'ending'); // the camera and microphone stop at once
  await ending;
  assert.equal(ended.length, 4);
  assert.equal(call.state().phase, 'over');
});

test('leaving the screen does not stop the retries', async () => {
  const { call, server, ended } = setup();
  await call.start();
  server.endFails = [0, 0];
  const ending = call.hangUp();
  call.dispose();
  await ending;
  assert.equal(ended.length, 3);
});

test('a server that says no is not asked again', async () => {
  const { call, server, ended } = setup();
  await call.start();
  server.endFails = [400];
  await call.hangUp();
  assert.equal(ended.length, 1);
});

test('if End never gets through, the status still finishes the screen', async () => {
  const { call, server, ended, wait } = setup();
  await call.start();
  server.endFails = Array(100).fill(0);
  await call.hangUp();
  assert.ok(ended.length >= 10 && ended.length <= 60, `gave up after ${ended.length}`);
  server.status = status({ status: 'ended', end_reason: 'room_finished' }); // the server's own clean-up
  await wait(3);
  assert.equal(call.state().phase, 'over');
});

test('a late status reply cannot bring a finished call back', async () => {
  const { call, server } = setup();
  await call.start();
  server.holdStatus = true;
  const first = call.poll();
  const second = call.poll();
  server.statusHeld[1](status({ status: 'ended', end_reason: 'parent_left' }));
  await second;
  server.statusHeld[0](status({ status: 'connected' }));
  await first;
  assert.equal(call.state().phase, 'over');
  assert.equal(call.state().status!.status, 'ended');
});

test('a status reply on its way cannot undo "the kiosk could not join"', async () => {
  const { call, server } = setup();
  await call.start();
  server.holdStatus = true;
  const late = call.poll();
  server.holdStatus = false;
  await call.mediaFailed('No microphone.');
  server.statusHeld[0](status({ status: 'connected' }));
  await late;
  assert.equal(call.state().phase, 'error');
});

test('only a starting or running call counts as using the kiosk', async () => {
  const { call, server } = setup();
  assert.equal(call.inProgress(), true);
  await call.start();
  assert.equal(call.inProgress(), true);
  await call.hangUp();
  assert.equal(call.inProgress(), false);
  const refusedCall = setup();
  refusedCall.server.startError = 'Amma is on another call.';
  await refusedCall.call.start();
  assert.equal(refusedCall.call.inProgress(), false);
});
