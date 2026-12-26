import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFreeWait } from '../src/lib/freeWait.ts';
import { createStallWatch } from '../src/lib/stall.ts';
import { clockAt } from './fakes.ts';

test('a new version waits until the kiosk has been left alone for a minute', () => {
  const clock = clockAt();
  const wait = createFreeWait(clock.now);
  assert.equal(wait.ready(true), false);
  clock.pass(59);
  assert.equal(wait.ready(true), false);
  wait.used(); // someone starts typing an ID
  clock.pass(30);
  assert.equal(wait.ready(true), false);
  clock.pass(31);
  assert.equal(wait.ready(true), true);
  assert.equal(wait.ready(false), false); // a student is logged in
  assert.equal(wait.ready(true), false); // and the minute starts again
});

test('no sound arriving for 6 seconds means their connection is lost', () => {
  const clock = clockAt();
  const watch = createStallWatch(clock.now);
  const at = (seconds: number, packets: number | null) => {
    clock.pass(seconds);
    return watch([{ id: 'parent-1', name: 'Amma', packets }]);
  };
  assert.deepEqual(at(0, 10), []);
  assert.deepEqual(at(2, 20), []);
  assert.deepEqual(at(2, 20), []);
  assert.deepEqual(at(4, 20), ['Amma']);
  assert.deepEqual(at(2, 25), []); // back again
  assert.deepEqual(at(10, null), []); // muted: nothing to watch
});
