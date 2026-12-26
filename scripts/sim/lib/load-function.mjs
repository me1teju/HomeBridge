// Runs a real Edge Function (supabase/functions/<name>/index.ts) inside Node.
//
// The function code is not changed. Only its two outside libraries are swapped:
//   @supabase/supabase-js → a stand-in that forwards every database and login
//                           call to the test's "backend" object
//   livekit-server-sdk    → the real library (same version), except that room
//                           commands go to the test's "rooms" object unless
//                           sim.realRooms is true
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const FUNCTIONS = join(here, '../../../supabase/functions');

export const TEST_ENV = {
  LIVEKIT_URL: 'wss://livekit.sim.test',
  LIVEKIT_API_KEY: 'simkey',
  LIVEKIT_API_SECRET: 'sim-secret-sim-secret-sim-secret-32',
  SUPABASE_URL: 'http://supabase.sim.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
};

// The functions log warnings on purpose in the failure cases we test.
// Run with SIM_VERBOSE=1 to see them.
if (!process.env.SIM_VERBOSE) console.log = console.warn = console.error = () => {};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('npm:@supabase/supabase-js')) {
      return { url: pathToFileURL(join(here, 'fake-supabase.mjs')).href, shortCircuit: true };
    }
    if (specifier.startsWith('npm:livekit-server-sdk')) {
      return { url: pathToFileURL(join(here, 'livekit-shim.mjs')).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

let copy = 0;

// Loads a fresh copy of the function (so nothing remembered from an earlier
// test is left) and returns its request handler.
//   sim = { env, backend, rooms, realRooms, log }
export async function loadFunction(name, sim) {
  globalThis.__sim = sim;
  sim.log ??= [];
  const env = { ...TEST_ENV, ...sim.env };
  let handler = null;
  globalThis.Deno = {
    env: { get: (key) => env[key] },
    serve: (fn) => {
      handler = fn;
    },
  };
  // The query string makes Node load index.ts and its shared helper again.
  copy += 1;
  await import(`${pathToFileURL(join(FUNCTIONS, name, 'index.ts')).href}?copy=${copy}`);
  if (!handler) throw new Error(`${name} did not call Deno.serve`);
  return handler;
}

// Calls a loaded function the way an app would, and returns { status, body }.
export async function call(handler, body, { headers = {}, method = 'POST', raw } = {}) {
  const res = await handler(
    new Request('http://supabase.sim.test/fn', {
      method,
      headers,
      body: method === 'POST' ? (raw ?? JSON.stringify(body ?? {})) : undefined,
    }),
  );
  const text = await res.text();
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: res.status, body: parsed };
}

export const signedIn = { Authorization: 'Bearer caller-jwt' };
