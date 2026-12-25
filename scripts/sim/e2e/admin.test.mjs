// Campus (admin) app journeys: login, card tap, recharge, undo, lost replies.
// The real app (test build in the browser) with a scripted stand-in server.
// A card tap is made with the test build's own "Simulate card" button.
//
//   ./build-web.sh   then   node --test e2e/admin.test.mjs
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchChrome } from '../lib/chrome.mjs';
import { makeSession, startServer } from '../lib/sim-server.mjs';
import { ADMIN_PORT } from './ports.mjs';

const webRoot = fileURLToPath(new URL('../.build/admin', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CARD = 'F1929821';

let chrome, server;
before(async () => {
  server = await startServer({ port: ADMIN_PORT, webRoot });
  chrome = await launchChrome();
});
after(async () => {
  await chrome?.close();
  await server?.close();
});

function world() {
  const w = {
    balance: 100,
    recharges: [], // rows in the recharges table
    recharge: null, // set to replace campus_recharge_by_card
    loggedOutByServer: false,
  };
  const login = makeSession('zone-1');
  const student = () => ({
    id: 'st1',
    student_code: 'MYP01260001',
    full_name: 'Ravi Kumar',
    balance: w.balance,
    is_blocked: false,
    blocked_reason: null,
    created_at: new Date().toISOString(),
  });
  // What the server does for one accepted recharge.
  w.apply = (amount) => {
    w.balance += amount;
    const row = {
      id: w.recharges.length + 1,
      amount,
      new_balance: w.balance,
      created_at: new Date().toISOString(),
      staff_name: 'Campus One',
      recharge_reversals: null,
    };
    w.recharges.unshift(row);
    return { ok: true, recharge: row };
  };
  w.handlers = {
    auth: {
      // The app asks this to check the login still works (PIN changed, campus blocked).
      user: () => {
        if (w.loggedOutByServer) throw Object.assign(new Error('session not found'), { status: 403, code: 'session_not_found' });
        return login.user;
      },
    },
    fn: {
      'zone-login': ({ zone_id, pin }) =>
        zone_id === 'MYP01' && pin === '123456'
          ? { access_token: login.access_token, refresh_token: login.refresh_token }
          : { status: 401, body: { error: 'Wrong Campus ID or PIN.' } },
    },
    table: {
      staff: () => [{ id: 'zone-1', full_name: 'Campus One', login_id: 'MYP01', role: 'operator', is_active: true, deleted_at: null }],
      recharges: () => w.recharges,
      students: () => [student()],
      student_contacts: () => [],
      student_cards: () => [],
    },
    rpc: {
      lookup_card: ({ p_uid }) => ({ ok: true, status: 'assigned', card_uid: p_uid, student_id: 'st1' }),
      campus_recharge_by_card: (args) => (w.recharge ? w.recharge(args) : w.apply(args.p_amount)),
      revert_recharge: ({ p_recharge_id }) => {
        const row = w.recharges.find((r) => r.id === p_recharge_id);
        row.recharge_reversals = { id: 1 };
        w.balance -= row.amount;
        return null;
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
  await phone.waitFor('PIN (6 numbers)');
  return { w, phone };
}
async function loggedIn(t) {
  const s = await start(t);
  await s.phone.type('e.g. MYP01', 'MYP01');
  await s.phone.type('••••••', '123456');
  await s.phone.tap('Log in');
  await s.phone.waitFor('Hello, Campus One');
  return s;
}
async function tapCard(phone) {
  await phone.tap('Simulate card');
  await phone.tap('Tap card');
}

test('A1 wrong PIN shows the server message', async (t) => {
  const { phone } = await start(t);
  await phone.type('e.g. MYP01', 'MYP01');
  await phone.type('••••••', '000000');
  await phone.tap('Log in');
  await phone.waitFor('Wrong Campus ID or PIN.');
});

test('A2 home shows today\'s cash, leaving out undone recharges', async (t) => {
  const { w, phone } = await start(t);
  w.apply(100);
  w.apply(50);
  w.recharges[0].recharge_reversals = { id: 9 };
  await phone.type('e.g. MYP01', 'MYP01');
  await phone.type('••••••', '123456');
  await phone.tap('Log in');
  await phone.waitFor('Today: ₹100 · 1 recharge');
});

test('A3 card tap → amount → confirm → recharged, with the card number sent', async (t) => {
  const { w, phone } = await loggedIn(t);
  await tapCard(phone);
  await phone.waitFor('Tap the amount');
  await phone.tap('₹100');
  await phone.waitFor('✓ Recharged');
  assert.deepEqual(server.calls('campus_recharge_by_card')[0].args.p_uid, CARD);
  assert.equal(server.calls('campus_recharge_by_card').length, 1);
  assert.equal(w.balance, 100 + server.calls('campus_recharge_by_card')[0].args.p_amount);
});

test('A4 daily limit: the refusal is shown and nothing is added', async (t) => {
  const { w, phone } = await loggedIn(t);
  w.recharge = () => ({ ok: false, message: "Today's recharge limit for this campus is reached." });
  await tapCard(phone);
  await phone.waitFor('Tap the amount');
  await phone.tap('₹100');
  await phone.waitFor("Today's recharge limit for this campus is reached.");
  assert.equal(w.balance, 100);
});

test('A5 Undo gives the tokens back', async (t) => {
  const { w, phone } = await loggedIn(t);
  await tapCard(phone);
  await phone.waitFor('Tap the amount');
  await phone.tap('₹100');
  await phone.waitFor('✓ Recharged');
  await phone.tap('Undo');
  await phone.waitFor(/Recharge of \d+ undone\./);
  assert.equal(w.balance, 100);
});

test('A6 taking the card off the phone goes back to Home', async (t) => {
  const { phone } = await loggedIn(t);
  await tapCard(phone);
  await phone.waitFor('Tap the amount');
  await phone.tap('Simulate card');
  await phone.tap('Take the card off the phone');
  await phone.waitFor('Hello, Campus One');
});

test('A7 PIN changed by a super user → logged out with the reason', async (t) => {
  const { w, phone } = await loggedIn(t);
  w.loggedOutByServer = true;
  await phone.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
  await phone.waitFor('You were logged out (the PIN was changed');
});

// The server adds the tokens but its answer never arrives (weak campus
// internet). The campus person has already taken the cash. If the screen looks
// as though nothing happened, they tap the amount again and the student is
// recharged twice.
test('A8 lost reply: the screen shows the recharge did happen', { todo: 'BUG: see TEST-REPORT' }, async (t) => {
  const { w, phone } = await loggedIn(t);
  w.recharge = (args) => {
    w.apply(args.p_amount);
    throw Object.assign(new Error('TypeError: Network request failed'), { status: 502, code: '' });
  };
  await tapCard(phone);
  await phone.waitFor('Tap the amount');
  await phone.tap('₹100');
  await phone.waitFor('Network request failed');
  await sleep(1500);
  const screen = await phone.text();
  assert.equal(w.balance, 200, 'the server did add the tokens');
  assert.match(screen, /Recent recharges/, 'the screen does not list the recharge that happened');
});

test('A9 tapping again after a lost reply must not recharge twice', { todo: 'BUG: see TEST-REPORT' }, async (t) => {
  const { w, phone } = await loggedIn(t);
  let first = true;
  w.recharge = (args) => {
    const done = w.apply(args.p_amount);
    if (first) {
      first = false;
      throw Object.assign(new Error('TypeError: Network request failed'), { status: 502, code: '' });
    }
    return done;
  };
  await tapCard(phone);
  await phone.waitFor('Tap the amount');
  await phone.tap('₹100');
  await phone.waitFor('Network request failed');
  await phone.tap('₹100');
  await phone.waitFor('✓ Recharged');
  assert.equal(w.balance, 200, 'one handover of cash must give one recharge of 100');
});

// The regular "is this login still good?" check hits a server that is busy or
// broken for a moment. The campus has done nothing wrong and should stay in.
for (const [id, status, code] of [
  ['A10', 500, 'unexpected_failure'],
  ['A11', 429, 'over_request_rate_limit'],
]) {
  test(`${id} server answers ${status} to the login check → still logged in`, { todo: 'BUG: see TEST-REPORT' }, async (t) => {
    const { w, phone } = await loggedIn(t);
    w.handlers.auth.user = () => {
      throw Object.assign(new Error('temporary problem'), { status, code });
    };
    await phone.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
    await sleep(2500);
    assert.match(await phone.text(), /Hello, Campus One/);
  });
}

test('A12 no internet during the login check → still logged in', async (t) => {
  const { phone } = await loggedIn(t);
  await phone.offline(true);
  await phone.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
  await sleep(2500);
  assert.match(await phone.text(), /Hello, Campus One/);
});
