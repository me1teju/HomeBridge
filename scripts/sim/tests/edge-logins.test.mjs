// The login and account functions: parent-login, zone-login, create-zone,
// delete-account. The throttle stand-in counts tries the way throttle_ok /
// throttle_note / throttle_take do in the database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authError, dbError } from '../lib/fake-supabase.mjs';
import { call, loadFunction, signedIn } from '../lib/load-function.mjs';

const ip = (n) => ({ 'cf-connecting-ip': `10.0.0.${n}` });
const count = (rows, key, failuresOnly) => rows.filter((r) => r.key === key && (!failuresOnly || !r.ok)).length;

function throttle(rows = []) {
  return {
    rows,
    rpc: {
      throttle_ok: ({ p_key, p_max, p_failures_only }) => count(rows, p_key, p_failures_only) < p_max,
      throttle_note: ({ p_key, p_ok }) => rows.push({ key: p_key, ok: p_ok }),
      // One database transaction with a lock per key: check and write together.
      throttle_take: ({ p_keys, p_maxes, p_failures_only }) => {
        if (p_keys.some((k, i) => count(rows, k, p_failures_only[i]) >= p_maxes[i])) return null;
        return p_keys.map((k) => rows.push({ key: k, ok: false }) - 1);
      },
      throttle_mark_ok: ({ p_ids }) => p_ids.forEach((i) => (rows[i].ok = true)),
    },
  };
}

// ---------------------------------------------------------------- parent-login

function parentSim(rows = []) {
  const t = throttle(rows);
  return {
    rows: t.rows,
    backend: {
      // Like the database, compares the last 10 digits (normalize_phone).
      rpc: {
        ...t.rpc,
        parent_login_email: ({ p_phone }) =>
          p_phone.replace(/\D/g, '').slice(-10) === '9000000001' ? 'p@x.test' : null,
      },
      auth: {
        signInWithPassword: ({ password }) => {
          if (password !== 'right-password') throw authError('Invalid login credentials', 'invalid_credentials');
          return { session: { access_token: 'at', refresh_token: 'rt' } };
        },
      },
    },
  };
}
const good = { phone: '+91 90000 00001', password: 'right-password' };

test('parent-login: right password → session; the try is marked OK', async () => {
  const sim = parentSim();
  const res = await call(await loadFunction('parent-login', sim), good, { headers: ip(1) });
  assert.deepEqual([res.status, res.body], [200, { access_token: 'at', refresh_token: 'rt' }]);
  assert.ok(sim.rows.length === 3 && sim.rows.every((r) => r.ok));
});

test('parent-login: plain messages for wrong password and unknown number', async () => {
  const fn = await loadFunction('parent-login', parentSim());
  let res = await call(fn, { ...good, password: 'nope' }, { headers: ip(1) });
  assert.deepEqual([res.status, res.body.error], [401, 'Wrong password entered.']);
  res = await call(fn, { ...good, phone: '9000000002' }, { headers: ip(1) });
  assert.deepEqual([res.status, res.body.code], [404, 'no_account']);
  assert.equal((await call(fn, { phone: '9000000001' }, { headers: ip(1) })).status, 400);
});

test('parent-login: 10 wrong passwords from one network → locked, even with the right one', async () => {
  const fn = await loadFunction('parent-login', parentSim());
  for (let i = 0; i < 10; i++) await call(fn, { ...good, password: 'nope' }, { headers: ip(1) });
  assert.equal((await call(fn, good, { headers: ip(1) })).status, 429);
  assert.equal((await call(fn, good, { headers: ip(2) })).status, 200, 'the real parent elsewhere still gets in');
});

test('parent-login: 60 guesses at the same moment cannot beat the limit', async () => {
  const fn = await loadFunction('parent-login', parentSim());
  const res = await Promise.all(
    Array.from({ length: 60 }, () => call(fn, { ...good, password: 'nope' }, { headers: ip(1) })),
  );
  assert.equal(res.filter((r) => r.status === 401).length, 10);
});

test('parent-login: a faked X-Forwarded-For does not change the network counted', async () => {
  const sim = parentSim();
  const fn = await loadFunction('parent-login', sim);
  await call(fn, good, { headers: { 'x-forwarded-for': '1.2.3.4' } });
  assert.ok(sim.rows.some((r) => r.key === 'parent-ip:unknown'));
});

// ---------------------------------------------------------------- zone-login

function zoneSim(rows = [], { pinChecks = [] } = {}) {
  const t = throttle(rows);
  return {
    rows: t.rows,
    pinChecks,
    backend: {
      rpc: {
        ...t.rpc,
        zone_login_check: ({ p_login_id, p_pin }) => {
          pinChecks.push(p_login_id);
          return p_pin === '123456'
            ? { ok: true, user_id: 'u1' }
            : { ok: false, error: 'Wrong Campus ID or PIN.' };
        },
      },
      auth: {
        getUserById: () => ({ user: { email: 'zone@x.invalid' } }),
        generateLink: () => ({ properties: { hashed_token: 'h' } }),
        verifyOtp: () => ({ session: { access_token: 'at', refresh_token: 'rt' } }),
      },
    },
  };
}
const zone = (headers, body = { zone_id: 'MYP01', pin: '123456' }) => ({ headers, body });
const zoneCall = (fn, { body, headers }) => call(fn, body, { headers });

test('zone-login: right PIN → session, wrong PIN → the server message', async () => {
  const fn = await loadFunction('zone-login', zoneSim());
  let res = await zoneCall(fn, zone(ip(1)));
  assert.deepEqual([res.status, res.body.access_token], [200, 'at']);
  res = await zoneCall(fn, zone(ip(1), { zone_id: 'MYP01', pin: '000000' }));
  assert.deepEqual([res.status, res.body.error], [401, 'Wrong Campus ID or PIN.']);
});

test('zone-login: 20 tries per network, then refused', async () => {
  const fn = await loadFunction('zone-login', zoneSim());
  for (let i = 0; i < 20; i++) await zoneCall(fn, zone(ip(1)));
  assert.equal((await zoneCall(fn, zone(ip(1)))).status, 429);
});

test('zone-login: when everyone together is over the limit, a clean network still gets in', async () => {
  const rows = Array.from({ length: 60 }, () => ({ key: 'zone-all', ok: false }));
  const fn = await loadFunction('zone-login', zoneSim(rows));
  assert.equal((await zoneCall(fn, zone(ip(7)))).status, 200);
});

// Each request checks the limit first and writes its try down afterwards, so
// requests sent at the same moment all pass the check. parent-login had the same
// gap and was fixed with throttle_take; zone-login was not.
test('zone-login: a burst of guesses cannot beat the 20-per-network limit', { todo: 'BUG: see TEST-REPORT' }, async () => {
  const pinChecks = [];
  const fn = await loadFunction('zone-login', zoneSim([], { pinChecks }));
  await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      zoneCall(fn, zone(ip(1), { zone_id: `C${i % 25}`, pin: '000000' })),
    ),
  );
  assert.ok(pinChecks.length <= 20, `${pinChecks.length} PINs were checked from one network`);
});

// ---------------------------------------------------------------- create-zone

function createSim({ isSuper = true, saveError } = {}) {
  const made = [];
  const removed = [];
  return {
    made,
    removed,
    backend: {
      rpc: {
        is_super_user: () => isSuper,
        super_create_zone: () => {
          if (saveError) throw dbError(saveError);
          return null;
        },
      },
      auth: {
        createUser: (args) => (made.push(args), { user: { id: 'new-user' } }),
        deleteUser: (id) => removed.push(id),
      },
    },
  };
}
const newZone = { login_id: 'ABC01', name: 'Test', pin: '123456' };
const create = async (sim, body = newZone, headers = signedIn) =>
  call(await loadFunction('create-zone', sim), body, { headers });

test('create-zone: only super users; nothing is created for others', async () => {
  const sim = createSim({ isSuper: false });
  assert.equal((await create(sim)).status, 403);
  assert.equal((await create(sim, newZone, {})).status, 401);
  assert.equal(sim.made.length, 0);
});

test('create-zone: PIN must be 6 numbers', async () => {
  const sim = createSim();
  assert.equal((await create(sim, { ...newZone, pin: '12ab' })).status, 400);
  assert.equal(sim.made.length, 0);
});

test('create-zone: if saving fails, the hidden login is removed again', async () => {
  const sim = createSim({ saveError: 'This Campus ID is already used' });
  const res = await create(sim);
  assert.deepEqual([res.status, res.body.error], [400, 'This Campus ID is already used']);
  assert.deepEqual(sim.removed, ['new-user']);
});

test('create-zone: success', async () => {
  const sim = createSim();
  assert.deepEqual((await create(sim)).body, { id: 'new-user' });
  assert.match(sim.made[0].email, /@zones\.homebridge\.invalid$/);
});

// ---------------------------------------------------------------- delete-account

function deleteSim({ user = { id: 'p1', email: 'p@x.test' }, staff = null, busy = [] } = {}) {
  const removed = [];
  return {
    removed,
    backend: {
      auth: {
        getUser: () => ({ user }),
        signInWithPassword: ({ password }) => {
          if (password !== 'right') throw authError('Invalid login credentials', 'invalid_credentials');
          return { session: {} };
        },
        deleteUser: (id) => removed.push(id),
      },
      table: { staff: () => staff, call_participants: () => busy },
    },
  };
}
const del = async (sim, password = 'right') =>
  call(await loadFunction('delete-account', sim), { password }, { headers: signedIn });

test('delete-account: needs a login, a password and the right password', async () => {
  assert.equal((await del(deleteSim({ user: null }))).status, 401);
  const sim = deleteSim();
  assert.equal((await del(sim, '')).status, 400);
  assert.equal((await del(sim, 'wrong')).status, 401);
  assert.equal(sim.removed.length, 0);
});

test('delete-account: staff logins and parents in a call are refused', async () => {
  let sim = deleteSim({ staff: { id: 'p1' } });
  assert.equal((await del(sim)).status, 403);
  sim = deleteSim({ busy: [{ id: 'x' }] });
  assert.equal((await del(sim)).status, 409);
  assert.equal(sim.removed.length, 0);
});

test('delete-account: deletes only the caller', async () => {
  const sim = deleteSim();
  assert.equal((await del(sim)).status, 200);
  assert.deepEqual(sim.removed, ['p1']);
});
