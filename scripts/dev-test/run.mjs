#!/usr/bin/env node
// Runs the new system on this computer so it can be tried with a real phone:
// database, call server (LiveKit), a mail catcher, the HomeBridge server and
// the student web app, plus test accounts. See docs/TESTING.md.
//
//   node scripts/dev-test/run.mjs          start everything (Ctrl+C stops it)
//   node scripts/dev-test/run.mjs code     a new kiosk pairing code (lasts 10 minutes)
//   node scripts/dev-test/run.mjs card A1B2C3D4   a test student for a real card
//   node scripts/dev-test/run.mjs reset    wipe the test data (stop it first)
//
// Test data only. Everything it saves is in infra/.devtest/ (git ignores it).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = path.join(ROOT, 'infra/.devtest');
const DB = 'homebridge_devtest';
const API = 'http://127.0.0.1:8080';
const SMTP_PORT = 12571;
const SECRETS = path.join(DIR, 'secrets.json');
const LOGINS = path.join(DIR, 'LOGINS.md');
const FIREBASE = path.join(DIR, 'firebase-service-account.json');

const die = (message) => {
  console.error(`\n${message}`);
  process.exit(1);
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

mkdirSync(DIR, { recursive: true });
const envFile = path.join(ROOT, 'infra/.env');
if (!existsSync(envFile)) die('infra/.env is missing: copy infra/.env.example and fill it (docs/SERVER.md).');
const env = Object.fromEntries(
  readFileSync(envFile, 'utf8')
    .split('\n')
    .map((line) => line.match(/^([A-Z0-9_]+)=(.*)$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^"(.*)"$/, '$1')]),
);
const password = () => `test ${randomBytes(4).toString('hex')}`;
const pin = () => String(randomInt(100000, 1000000));
const saved = () => JSON.parse(readFileSync(SECRETS, 'utf8'));
const save = (data) => writeFileSync(SECRETS, JSON.stringify(data, null, 2));
if (!existsSync(SECRETS)) {
  save({ livekitKey: `dev${randomBytes(4).toString('hex')}`, livekitSecret: randomBytes(32).toString('hex') });
}

// ---- database ----
const psql = (database, query) =>
  execFileSync('psql', ['-h', '127.0.0.1', '-p', '5433', '-U', 'postgres', '-d', database, '-Atc', query], {
    env: { ...process.env, PGPASSWORD: env.POSTGRES_PASSWORD },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .toString()
    .trim();

function database() {
  try {
    psql('postgres', 'select 1');
  } catch {
    const started = spawnSync(path.join(ROOT, 'infra/dev-postgres.sh'), ['start'], { stdio: 'inherit' });
    if (started.status !== 0) die('Could not start Postgres on port 5433 (see the message above).');
  }
  if (!psql('postgres', `select 1 from pg_database where datname = '${DB}'`)) psql('postgres', `create database ${DB}`);
}

// ---- the server's own API, used to make the test accounts ----
async function send(method, url, token, body) {
  const reply = await fetch(API + url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await reply.text();
  if (!reply.ok) throw new Error(`${method} ${url} answered ${reply.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

function totp(base32) {
  const bits = [...base32.replace(/=+$/, '')]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', key).update(step).digest();
  const at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1000000).padStart(6, '0');
}

async function superToken(data) {
  for (let tries = 0; ; tries++) {
    const first = await send('POST', '/v1/auth/super/login', null, { email: data.superEmail, password: data.superPassword });
    try {
      return (await send('POST', '/v1/auth/super/mfa/verify', first.access_token, { code: totp(data.totpSecret) }))
        .access_token;
    } catch (error) {
      if (tries) throw error;
      console.log('Waiting for the next authenticator code (the server takes each one once)…');
      await sleep(30_000 - (Date.now() % 30_000) + 500);
    }
  }
}

async function seed(mail) {
  const data = {
    ...saved(),
    superEmail: 'boss@example.test',
    superPassword: password(),
    campusId: 'MYP01',
    campusPin: pin(),
    unlockPin: pin(),
    parentPhone: '9876543210',
    parentEmail: 'parent@example.test',
    parentPassword: password(),
    card: 'A1B2C3D4',
  };
  execFileSync(serverBinary, ['create-super-user', data.superEmail, 'Test Boss'], {
    env: { ...serverEnv(), SUPER_USER_PASSWORD: data.superPassword },
    stdio: 'ignore',
  });
  const first = await send('POST', '/v1/auth/super/login', null, { email: data.superEmail, password: data.superPassword });
  data.totpSecret = (await send('POST', '/v1/auth/super/mfa/enroll', first.access_token, {})).secret;
  const boss = (await send('POST', '/v1/auth/super/mfa/verify', first.access_token, { code: totp(data.totpSecret) }))
    .access_token;
  const zone = await send('POST', '/v1/super/zones', boss, { login_id: data.campusId, name: 'Test Campus', pin: data.campusPin });
  const campus = (await send('POST', '/v1/auth/zone/login', null, { campus_id: data.campusId, pin: data.campusPin }))
    .access_token;
  data.kioskId = await send('POST', '/v1/super/kiosks', boss, { name: 'Laptop', location: 'Desk', operator_id: zone.id });
  await send('POST', `/v1/super/kiosks/${data.kioskId}/login-mode`, boss, { mode: 'id_or_card' });
  await send('POST', `/v1/super/kiosks/${data.kioskId}/pin`, boss, { pin: data.unlockPin });
  const added = await send('POST', '/v1/staff/students', campus, {
    name: 'Ravi Kumar',
    card_uid: data.card,
    parents: [{ name: 'Amma', phone: data.parentPhone }],
  });
  data.studentId = added.student_id;
  data.roll = added.student_code;
  await send('POST', '/v1/staff/recharges/by-card', campus, { student_id: added.student_id, card_uid: data.card, amount: 200, request_id: randomUUID() });

  // The parent account, exactly as the app makes it: a code by email.
  await send('POST', '/v1/auth/parent/signup/start', null, { phone: data.parentPhone, email: data.parentEmail });
  let code;
  for (let i = 0; i < 50 && !code; i++) {
    code = [...mail.join('\n').matchAll(/Your code is (\d{6})/g)].pop()?.[1];
    if (!code) await sleep(200);
  }
  if (!code) throw new Error('The parent sign-up code never reached the mail catcher.');
  await send('POST', '/v1/auth/parent/signup/verify', null, {
    email: data.parentEmail,
    code,
    phone: data.parentPhone,
    password: data.parentPassword,
    device_id: randomUUID(),
  });
  data.seeded = true;
  save(data);
}

// ---- settings for the server ----
const serverBinary = path.join(ROOT, 'backend/target/debug/hb-api');
let lan;

function lanAddress() {
  const found = Object.entries(os.networkInterfaces())
    .filter(([name]) => !/^(lo|docker|br-|veth|virbr|tailscale|wg|tun)/.test(name))
    .flatMap(([, list]) => list ?? [])
    .find((a) => a.family === 'IPv4' && !a.internal);
  if (!found) die('This computer is not on a network. Connect to Wi-Fi and try again.');
  const bits = Number(found.cidr.split('/')[1]);
  const number = found.address.split('.').reduce((n, part) => n * 256 + Number(part), 0);
  const size = 2 ** (32 - bits);
  const base = Math.floor(number / size) * size;
  const subnet = `${[24, 16, 8, 0].map((shift) => Math.floor(base / 2 ** shift) % 256).join('.')}/${bits}`;
  return { ip: found.address, subnet };
}

function serverEnv() {
  const data = saved();
  const login = (user, secret) => `postgres://${user}:${secret}@127.0.0.1:5433/${DB}`;
  return {
    ...process.env,
    ...env,
    MIGRATION_DATABASE_URL: login('postgres', env.POSTGRES_PASSWORD),
    DATABASE_URL: login('hb_app', env.HB_APP_PASSWORD),
    BIND_ADDR: '0.0.0.0:8080',
    LIVEKIT_URL: `ws://${lan.ip}:7880`,
    LIVEKIT_API_KEY: data.livekitKey,
    LIVEKIT_API_SECRET: data.livekitSecret,
    CORS_ORIGINS: '',
    SMTP_HOST: '127.0.0.1',
    SMTP_PLAINTEXT: 'true',
    SMTP_PORT: String(SMTP_PORT),
    FIREBASE_SERVICE_ACCOUNT_B64: existsSync(FIREBASE) ? readFileSync(FIREBASE).toString('base64') : '',
  };
}

// ---- keeps every email the server sends, instead of sending it ----
function mailCatcher() {
  const mail = [];
  const server = net.createServer((socket) => {
    let body = false;
    let buffer = '';
    let message = [];
    socket.write('220 test\r\n');
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\r\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (body) {
          if (line !== '.') message.push(line);
          else {
            body = false;
            const text = message.join('\n');
            mail.push(text);
            message = [];
            const code = text.match(/Your code is (\d{6})/)?.[1];
            if (code) console.log(`\n[email] A code was emailed: ${code}\n`);
            socket.write('250 queued\r\n');
          }
        } else if (line.startsWith('DATA')) {
          body = true;
          socket.write('354 go on\r\n');
        } else if (line.startsWith('QUIT')) socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  return new Promise((done, failed) => {
    server.once('error', failed);
    server.listen(SMTP_PORT, '127.0.0.1', () => done(mail));
  });
}

// ---- start and stop ----
const children = [];
let stopping = false;
function stop(code = 0) {
  stopping = true;
  for (const child of children) {
    try {
      process.kill(-child.pid, 'SIGTERM'); // the whole group: npm starts its own child
    } catch {}
  }
  process.exit(code);
}

function run(name, command, args, options = {}) {
  const log = path.join(DIR, `${name}.log`);
  const out = openSync(log, 'w');
  const child = spawn(command, args, { stdio: ['ignore', out, out], detached: true, ...options });
  child.on('exit', (code) => {
    if (stopping) return;
    console.error(`\n${name} stopped (code ${code}). Its log: ${log}`);
    console.error(readFileSync(log, 'utf8').split('\n').slice(-15).join('\n'));
    stop(1);
  });
  child.on('error', (error) => die(`Could not start ${name}: ${error.message}`));
  children.push(child);
}

async function waitFor(name, url) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await sleep(300);
  }
  console.error(`${name} did not answer at ${url}. Look in ${DIR}/${name}.log`);
  stop(1);
}

const portBusy = (port) =>
  new Promise((done) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.destroy();
      done(true);
    });
    socket.on('error', () => done(false));
  });

async function start() {
  for (const port of [8080, 7880, 5175]) {
    if (await portBusy(port)) die(`Port ${port} is already in use. Is this script already running in another terminal?`);
  }
  const livekit = [path.join(ROOT, 'infra/.tools/livekit-server'), 'livekit-server'].find(
    (p) => spawnSync(p, ['--version']).status === 0,
  );
  if (!livekit) die('livekit-server is missing. docs/TESTING.md says how to get it.');
  if (!existsSync(path.join(ROOT, 'apps/student-web/node_modules'))) die('Run `npm ci` in apps/student-web first.');

  lan = lanAddress();
  database();
  console.log('Building the server (the first time takes a few minutes)…');
  if (spawnSync('cargo', ['build', '-p', 'hb-api'], { cwd: path.join(ROOT, 'backend'), stdio: 'inherit' }).status !== 0) {
    die('The server did not build (see above).');
  }
  execFileSync(serverBinary, ['migrate'], { env: serverEnv(), stdio: ['ignore', 'ignore', 'inherit'] });

  const { livekitKey, livekitSecret } = saved();
  const config = path.join(DIR, 'livekit.yaml');
  writeFileSync(
    config,
    `port: 7880
bind_addresses: ['0.0.0.0']
rtc:
  tcp_port: 7881
  port_range_start: 50000
  port_range_end: 50100
  use_external_ip: false
  node_ip: ${lan.ip}
keys:
  ${livekitKey}: ${livekitSecret}
webhook:
  api_key: ${livekitKey}
  urls:
    - ${API}/v1/webhooks/livekit
`,
  );

  const mail = await mailCatcher().catch((e) => die(`The mail catcher could not start: ${e.message}`));
  run('livekit', livekit, ['--config', config]);
  run('server', serverBinary, [], { env: serverEnv() });
  await waitFor('server', `${API}/readyz`);
  run('student-web', 'npm', ['run', 'dev', '--', '--host'], {
    cwd: path.join(ROOT, 'apps/student-web'),
    env: { ...process.env, HB_SERVER: API },
  });
  await waitFor('student-web', 'http://localhost:5175');

  // Seeded already means the accounts in secrets.json exist in this database.
  if (!saved().seeded || psql(DB, 'select count(*) from students') === '0') await seed(mail);
  writeFileSync(path.join(ROOT, 'apps/parent/.env'), `EXPO_PUBLIC_API_URL=http://${lan.ip}:8080\n`);

  const data = saved();
  const code = await pairingCode(data);
  writeFileSync(
    LOGINS,
    `# Test logins (this computer only)

| What | Value |
|---|---|
| Student web app | http://localhost:5175 |
| Student ID (roll number) | ${data.roll} |
| Kiosk unlock PIN | ${data.unlockPin} |
| Parent app: phone | ${data.parentPhone} |
| Parent app: password | ${data.parentPassword} |
| Parent app: server | http://${lan.ip}:8080 |
| Super user | ${data.superEmail} / ${data.superPassword} |
| Super authenticator secret | ${data.totpSecret} |
| Campus ID / PIN | ${data.campusId} / ${data.campusPin} |
`,
  );
  console.log(`
Everything is running. Keep this window open (Ctrl+C stops it).

  Student web app : http://localhost:5175   (on this computer, use only this address)
  Raspberry Pi    : http://${lan.ip}:5175   (only with the option in docs/RASPBERRY-PI.md:
                    a plain browser blocks the microphone there)
  Pairing code    : ${code}   (10 minutes; a new one: node scripts/dev-test/run.mjs code)
  Test logins     : infra/.devtest/LOGINS.md
  Calls ring when the parent app is closed: ${existsSync(FIREBASE) ? 'yes (Firebase file found)' : 'no, only while it is open (docs/TESTING.md)'}

So the phone can reach this computer, allow it through the firewall once:

  sudo ufw allow from ${lan.subnet} to any port 8080,8092,5175,7880,7881 proto tcp
  sudo ufw allow from ${lan.subnet} to any port 50000:50100 proto udp

Then, in a second terminal, serve the parent app to the phone:

  cd apps/parent && npx expo start --dev-client --port 8092

and on the phone open the app and enter   http://${lan.ip}:8092
`);
}

async function pairingCode(data) {
  return send('POST', `/v1/super/kiosks/${data.kioskId}/pairing-code`, await superToken(data), {});
}

const command = process.argv[2] ?? 'start';
if (command === 'start') {
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  await start().catch((error) => {
    console.error(`\n${error.message}`);
    stop(1);
  });
} else if (command === 'code') {
  if (!(await portBusy(8080))) die('Start it first: node scripts/dev-test/run.mjs');
  console.log(`Pairing code: ${await pairingCode(saved())}   (10 minutes)`);
} else if (command === 'card') {
  const uid = (process.argv[3] ?? '').replace(/[\s:]/g, '').toUpperCase();
  if (!/^[0-9A-F]{8}([0-9A-F]{6})?$/.test(uid)) die('Give the card number: 8 or 14 characters, 0-9 and A-F.');
  if (!(await portBusy(8080))) die('Start it first: node scripts/dev-test/run.mjs');
  const data = saved();
  const campus = (await send('POST', '/v1/auth/zone/login', null, { campus_id: data.campusId, pin: data.campusPin }))
    .access_token;
  try {
    const added = await send('POST', '/v1/staff/students', campus, {
      name: `Card ${uid.slice(-4)}`,
      card_uid: uid,
      parents: [{ name: 'Amma', phone: data.parentPhone }],
    });
    await send('POST', '/v1/staff/recharges/by-card', campus, { student_id: added.student_id, card_uid: uid, amount: 100, request_id: randomUUID() });
    console.log(`Card ${uid} is roll number ${added.student_code}; 100 tokens added.`);
  } catch (error) {
    die(error.message);
  }
} else if (command === 'reset') {
  if (await portBusy(8080)) die('Stop it first (Ctrl+C in its window).');
  database();
  psql('postgres', `drop database if exists ${DB} with (force)`);
  for (const file of [SECRETS, LOGINS]) rmSync(file, { force: true }); // the Firebase file stays
  console.log('Test data wiped. The next start makes new test accounts.');
} else die('Usage: node scripts/dev-test/run.mjs [start|code|card <number>|reset]');
