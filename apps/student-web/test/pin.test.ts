import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPinGate, createUnlockLog } from '../src/lib/pin.ts';
import { clockAt, memory, ok, refused } from './fakes.ts';

// The hash check itself is bcryptjs; here "hash:<pin>" stands for it.
const compare = (pin: string, hash: string) => hash === `hash:${pin}`;

function gate() {
  const store = memory();
  const clock = clockAt();
  const make = () => createPinGate({ store, now: clock.now, compare });
  return { store, clock, make, gate: make() };
}

test('without a PIN set, the message says who can set one', async () => {
  const { gate: g } = gate();
  assert.match((await g.tryPin('123456'))!, /^No unlock PIN is set/);
});

test('the right PIN opens, a wrong one counts down', async () => {
  const { gate: g } = gate();
  g.setHash('hash:123456');
  assert.equal(await g.tryPin('000000'), 'Wrong PIN (4 tries left).');
  assert.equal(await g.tryPin('123456'), null);
  assert.equal(await g.tryPin('000000'), 'Wrong PIN (4 tries left).');
});

test('five wrong PINs lock it, longer each time, also after a restart', async () => {
  const { gate: g, clock, make } = gate();
  g.setHash('hash:123456');
  for (let i = 0; i < 4; i++) await g.tryPin('000000');
  assert.equal(await g.tryPin('000000'), 'Wrong PIN. Too many tries: wait 60 seconds.');
  // Even the right PIN, and even after a reload.
  assert.equal(await make().tryPin('123456'), 'Too many wrong PINs. Try again in 60 seconds.');
  clock.pass(61);
  for (let i = 0; i < 4; i++) await g.tryPin('000000');
  assert.equal(await g.tryPin('000000'), 'Wrong PIN. Too many tries: wait 2 minutes.');
});

test('the saved PIN goes when the server has none', async () => {
  const { gate: g } = gate();
  g.setHash('hash:123456');
  g.setHash(null);
  assert.match((await g.tryPin('123456'))!, /^No unlock PIN/);
});

test('an unlock made offline is sent later, once', async () => {
  const store = memory();
  const sent: string[] = [];
  let online = false;
  const log = createUnlockLog({
    store,
    now: () => Date.parse('2026-12-25T10:00:00Z'),
    send: (at) => (online ? (sent.push(at), ok(null)) : refused('No internet', 0)),
  });
  await log.add();
  assert.deepEqual(sent, []);
  online = true;
  await log.flush();
  await log.flush();
  assert.deepEqual(sent, ['2026-12-25T10:00:00.000Z']);
});
