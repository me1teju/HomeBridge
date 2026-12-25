// Super app journeys: the two-step login and changing the rules.
// The real app (browser build) with a scripted stand-in server.
//
//   ./build-web.sh   then   node --test e2e/super.test.mjs
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchChrome } from '../lib/chrome.mjs';
import { dbError } from '../lib/fake-supabase.mjs';
import { makeSession, startServer } from '../lib/sim-server.mjs';
import { SUPER_PORT } from './ports.mjs';

const webRoot = fileURLToPath(new URL('../.build/super', import.meta.url));

let chrome, server;
before(async () => {
  server = await startServer({ port: SUPER_PORT, webRoot });
  chrome = await launchChrome();
});
after(async () => {
  await chrome?.close();
  await server?.close();
});

function world() {
  const w = { role: 'super_user', priceError: null };
  const factor = { id: 'f1', factor_type: 'totp', status: 'verified', friendly_name: 'Hello Bheta Super', created_at: new Date().toISOString() };
  const user = { email: 'boss@x.test', factors: [factor] };
  const passwordOnly = makeSession('super-1', user, { aal: 'aal1', amr: [{ method: 'password', timestamp: 1 }] });
  const withCode = makeSession('super-1', user, { aal: 'aal2', amr: [{ method: 'totp', timestamp: 2 }] });
  w.handlers = {
    auth: {
      token: ({ password }) => {
        if (password !== 'right-password')
          throw Object.assign(new Error('Invalid login credentials'), { status: 400, code: 'invalid_credentials' });
        return passwordOnly;
      },
      user: () => passwordOnly.user,
      'factors/f1/challenge': () => ({ id: 'ch1', type: 'totp', expires_at: Math.floor(Date.now() / 1000) + 300 }),
      'factors/f1/verify': ({ code }) => {
        if (code !== '123456')
          throw Object.assign(new Error('Invalid TOTP code entered'), { status: 422, code: 'mfa_verification_failed' });
        return withCode;
      },
    },
    rpc: {
      staff_email_exists: () => true,
      super_open_recharge_alerts: () => [],
      super_set_call_prices: () => {
        if (w.priceError) throw dbError(w.priceError);
        return null;
      },
    },
    table: {
      staff: () => [{ id: 'super-1', full_name: 'Boss', role: w.role, is_active: true }],
      token_settings: () => [{ video_rate: 2.5, audio_rate: 2, calls_free: false, contact_fee_on: false, contact_fee: 50, updated_at: null, updated_by_name: null }],
      recharge_limits: () => [{ notify_at: 5000, stop_at: 10000, updated_at: null, updated_by_name: null }],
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
  await phone.waitFor('Super users only');
  return { w, phone };
}
async function signIn(phone, password = 'right-password') {
  await phone.type('you@example.com', 'boss@x.test');
  await phone.type('Password', password);
  await phone.tap('Sign in');
}
async function atHome(t) {
  const s = await start(t);
  await signIn(s.phone);
  await s.phone.waitFor('Authenticator code');
  await s.phone.type('123456', '123456');
  await s.phone.tap('Continue');
  await s.phone.waitFor('Token rules');
  return s;
}

test('S1 password alone is not enough: the authenticator code is asked for', async (t) => {
  const { phone } = await start(t);
  await signIn(phone);
  await phone.waitFor('Authenticator code');
  assert.doesNotMatch(await phone.text(), /Token rules|Insights/);
});

test('S2 a wrong code is refused', async (t) => {
  const { phone } = await start(t);
  await signIn(phone);
  await phone.waitFor('Authenticator code');
  await phone.type('123456', '000000');
  await phone.tap('Continue');
  await phone.waitFor('That code is wrong or too old');
});

test('S3 wrong password', async (t) => {
  const { phone } = await start(t);
  await signIn(phone, 'nope');
  await phone.waitFor('Wrong password entered.');
});

test('S4 a campus account is turned away', async (t) => {
  const { w, phone } = await start(t);
  w.role = 'operator';
  await signIn(phone);
  await phone.waitFor('This app is for super users only');
});

test('S5 changing a call price sends exactly the new prices', async (t) => {
  const { phone } = await atHome(t);
  await phone.tap('Token rules');
  await phone.waitFor('Call prices');
  // The video price box is the one that holds 2.5.
  await phone.evaluate(`(() => {
    const box = [...document.querySelectorAll('input')].find((i) => i.value === '2.5');
    box.focus(); box.select();
  })()`);
  await phone.insert('3.5');
  await phone.tap('Save', { nth: -1 });
  await phone.waitFor('Saved. Kiosks show the new prices');
  assert.deepEqual(server.calls('super_set_call_prices')[0].args, { p_video: 3.5, p_audio: 2, p_free: false });
});
