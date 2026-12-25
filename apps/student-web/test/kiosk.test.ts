import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKiosk } from '../src/lib/kiosk.ts';
import { ok, refused } from './fakes.ts';

function setup() {
  const calls = { signIns: 0, statuses: 0 };
  const server = {
    signedIn: false,
    status: { paired: false } as Record<string, unknown> | 'offline',
  };
  const pins: (string | null)[] = [];
  const kiosk = createKiosk({
    appVersion: 'web 1.0.0',
    onPinHash: (hash) => pins.push(hash),
    api: {
      auth: {
        getSession: async () => (server.signedIn ? {} : null),
        kioskAnonymous: () => {
          calls.signIns++;
          server.signedIn = true;
          return ok({});
        },
      },
      kiosk: {
        status: () => {
          calls.statuses++;
          return server.status === 'offline' ? refused('No internet connection.', 0) : ok(server.status);
        },
        pair: (code: string) => {
          if (code !== '12345678') return ok({ ok: false, error: 'Wrong or expired code.' });
          server.status = { paired: true, enabled: true, kiosk_id: 'k', kiosk_name: 'Hostel A', login_mode: 'card' };
          return ok({ ok: true });
        },
      },
    },
  });
  return { kiosk, server, calls, pins };
}

test('a new computer signs itself in once and asks to be paired', async () => {
  const { kiosk, calls } = setup();
  await Promise.all([kiosk.refresh(), kiosk.refresh()]);
  await kiosk.refresh();
  assert.equal(kiosk.state().status.state, 'unpaired');
  assert.equal(calls.signIns, 1);
});

test('pairing shows the server reason, then becomes a ready kiosk', async () => {
  const { kiosk } = setup();
  await kiosk.refresh();
  assert.equal(await kiosk.pair('00000000'), 'Wrong or expired code.');
  assert.equal(await kiosk.pair('12345678'), null);
  assert.deepEqual(kiosk.state().status, { state: 'ready', kioskId: 'k', kioskName: 'Hostel A', loginMode: 'card' });
});

test('switched off, unknown login mode, and the unlock PIN', async () => {
  const { kiosk, server, pins } = setup();
  server.status = { paired: true, enabled: false, kiosk_id: 'k', kiosk_name: 'Hostel A', unlock_pin_hash: 'h' };
  await kiosk.refresh();
  assert.deepEqual(kiosk.state().status, { state: 'disabled', kioskName: 'Hostel A' });
  assert.deepEqual(pins, ['h']);
  server.status = { paired: true, enabled: true, kiosk_id: 'k', kiosk_name: 'Hostel A', login_mode: 'face' };
  await kiosk.refresh();
  assert.equal((kiosk.state().status as { loginMode: string }).loginMode, 'id');
});

test('a working kiosk keeps its screen when the network drops', async () => {
  const { kiosk, server } = setup();
  server.status = 'offline';
  await kiosk.refresh();
  assert.deepEqual(kiosk.state().status, { state: 'error', message: 'No internet connection.' });
  server.status = { paired: true, enabled: true, kiosk_id: 'k', kiosk_name: 'Hostel A' };
  await kiosk.refresh();
  server.status = 'offline';
  await kiosk.refresh();
  assert.equal(kiosk.state().status.state, 'ready');
});
