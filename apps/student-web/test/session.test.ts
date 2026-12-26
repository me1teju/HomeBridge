import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSessionStore } from '../src/lib/session.ts';
import type { Notice, StudentView } from '../src/lib/types.ts';
import { clockAt, memory, ok, refused, settle } from './fakes.ts';

const view = (notifications: Notice[] = []): StudentView => ({
  student: { code: 'MYP01260001', name: 'Ravi', balance: 100 },
  prices: { video: 2.5, audio: 2, free: false },
  contacts: [{ slot: 1, name: 'Amma' }],
  notifications,
  unread: notifications.filter((n) => !n.read).length,
});
const callMe = (id: number): Notice => ({
  id,
  kind: 'call_me',
  slot: 1,
  contact_name: 'Amma',
  created_at: `2026-12-25T10:00:0${id}Z`,
  read: false,
});

function setup(saved?: object) {
  const store = memory(saved ? { 'hb-student': JSON.stringify(saved) } : {});
  const clock = clockAt();
  const server = { view: view(), ended: null as string | null, offline: false, holdLogin: false, cardLogins: 0 };
  const logouts: [string, string][] = [];
  const watching = new Set<string>();
  let push: ((type: string) => void) | undefined;
  const held: (() => void)[] = [];
  const hold = (reply: () => Promise<any>): Promise<any> =>
    server.holdLogin ? new Promise((done) => held.push(() => done(reply()))) : reply();
  const session = createSessionStore({
    store,
    now: clock.now,
    api: {
      login: (code: string) =>
        hold(() => (code === 'MYP01260001' ? ok({ session_id: 's1', ...server.view }) : refused('ID not found.'))),
      loginCard: (uid: string) => {
        server.cardLogins++;
        return hold(() =>
          uid === 'F1929821'
            ? ok({ ok: true, session_id: 's2', ...server.view })
            : ok({ ok: false, message: 'This card is not registered.' }),
        );
      },
      session: () =>
        server.offline ? refused('No internet', 0) : server.ended ? refused(server.ended) : ok(server.view),
      logout: (id: string, reason: string) => (logouts.push([id, reason]), ok(null)),
      watch: (id: string, onEvent: (event: { type: string }) => void) => {
        watching.add(id);
        push = (type) => onEvent({ type });
        return () => void watching.delete(id);
      },
    },
  });
  /** One-second ticks, as the app does. */
  const wait = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      clock.pass(1);
      session.tick();
    }
    await settle();
  };
  return { session, server, held, store, clock, logouts, watching, wait, push: (type: string) => push!(type) };
}

test('logging in and out', async () => {
  const { session, logouts, watching, store } = setup();
  assert.equal(await session.login('WRONG'), 'ID not found.');
  assert.equal(await session.login('MYP01260001'), null);
  assert.equal(session.state().session!.student.name, 'Ravi');
  assert.deepEqual([...watching], ['s1']);
  await session.logout();
  assert.equal(session.state().session, null);
  assert.equal(session.state().endedMessage, null);
  assert.deepEqual(logouts, [['s1', 'logout']]);
  assert.equal(watching.size, 0);
  assert.equal(store.items.size, 0);
});

test('two minutes without a touch logs out, with a warning first', async () => {
  const { session, wait, logouts } = setup();
  await session.login('MYP01260001');
  await wait(106);
  assert.equal(session.state().secondsLeft, 14);
  session.touched();
  await wait(119);
  assert.notEqual(session.state().session, null);
  await wait(1);
  assert.equal(session.state().session, null);
  assert.match(session.state().endedMessage!, /nobody touched the screen for 2 minutes/);
  assert.deepEqual(logouts, [['s1', 'timeout']]);
});

test('a call counts as using the kiosk', async () => {
  const { session, wait } = setup();
  await session.login('MYP01260001');
  session.setInCall(true);
  await wait(600);
  assert.notEqual(session.state().session, null);
});

test('blocked or logged in elsewhere sends back to login; no network does not', async () => {
  const { session, server, wait } = setup();
  await session.login('MYP01260001');
  server.offline = true;
  await wait(16);
  assert.notEqual(session.state().session, null);
  server.offline = false;
  server.ended = 'Session ended: your ID was just used to log in at another kiosk.';
  await wait(16);
  assert.equal(session.state().session, null);
  assert.equal(session.state().endedMessage, server.ended);
});

test('a new "Call me" arrives at once and pops up; old ones do not', async () => {
  const { session, server, push } = setup();
  server.view = view([callMe(1)]);
  await session.login('MYP01260001');
  assert.equal(session.state().alert, null);
  push('notice'); // nothing new since logging in
  await settle();
  assert.equal(session.state().alert, null);
  server.view = view([callMe(2), callMe(1)]);
  push('notice');
  await settle();
  assert.equal(session.state().alert!.id, 2);
  session.dismissAlert();
  push('notice');
  await settle();
  assert.equal(session.state().alert, null);
});

test('a refresh of the page brings the student back', async () => {
  const clock = clockAt();
  const { session, watching } = setup({ id: 's1', lastTouch: clock.now() - 30_000 });
  assert.equal(session.state().restoring, true);
  await session.restore();
  assert.equal(session.state().restoring, false);
  assert.equal(session.state().session!.id, 's1');
  assert.deepEqual([...watching], ['s1']);
});

test('a saved login that sat too long is closed, not reopened', async () => {
  const clock = clockAt();
  const { session, logouts } = setup({ id: 's1', lastTouch: clock.now() - 121_000 });
  await session.restore();
  assert.equal(session.state().session, null);
  assert.match(session.state().endedMessage!, /2 minutes/);
  assert.deepEqual(logouts, [['s1', 'timeout']]);
});

test('a late answer cannot bring a logged-out student back', async () => {
  const { session } = setup();
  await session.login('MYP01260001');
  const late = session.refresh();
  await session.logout();
  await late;
  assert.equal(session.state().session, null);
});

test('tapping a card', async () => {
  const { session } = setup();
  assert.equal(await session.card('00000000'), 'This card is not registered.');
  assert.equal(await session.card('F1929821'), null);
  assert.equal(session.state().session!.id, 's2');
  assert.equal(await session.card('F1929821'), null); // the same card again
  assert.equal(await session.card('AAAAAAAA'), 'Someone is logged in. Please log out first.');
  assert.equal(session.state().session!.id, 's2');
});

test('a tap on the "Still there?" warning does not go through to the screen under it', async () => {
  const { session, wait } = setup();
  await session.login('MYP01260001');
  await wait(100);
  session.activity(); // ordinary use before the warning counts
  assert.equal(session.state().secondsLeft, 120);
  await wait(110);
  session.activity(); // the press on the warning: the warning must stay
  assert.equal(session.state().secondsLeft, 10);
  session.touched(); // its own button
  assert.equal(session.state().secondsLeft, 120);
});

test('one login at a time', async () => {
  const { session, server, held } = setup();
  server.holdLogin = true;
  const byId = session.login('MYP01260001');
  assert.equal(await session.card('F1929821'), null);
  assert.equal(server.cardLogins, 0);
  held.shift()!();
  await byId;
  assert.equal(session.state().session!.id, 's1');

  await session.logout();
  const byCard = session.card('F1929821');
  assert.equal(await session.login('MYP01260001'), null);
  held.shift()!();
  await byCard;
  assert.equal(held.length, 0);
  assert.equal(session.state().session!.id, 's2');
});
