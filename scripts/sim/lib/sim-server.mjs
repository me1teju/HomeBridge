// Stand-in for the Supabase server, as the apps see it over the internet, and a
// web server for the app's browser build. One per app, on its own port.
//
//   handlers.rpc[name](args, user)  → data        (throw dbError() to refuse)
//   handlers.table[name](url)       → rows read straight from a table
//   handlers.auth[name](body, req)  → replaces the default login answer
//   handlers.fn[name](body, req)    → { status, body }  or just the body
//   handlers.anyRpc(name, args, user) / handlers.anyFn(name, body, req)
//                                     used when there is no handler by name
//
// Everything the app asks for is kept in server.log, so a test can check what
// the app really sent.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { extname, join, normalize } from 'node:path';

const TYPES = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.wav': 'audio/wav',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
};

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

// A login in the shape supabase-js expects. The signature is not checked here.
// claims = extra things written inside the login token (e.g. { aal: 'aal2' }).
export function makeSession(userId = randomUUID(), extra = {}, claims = {}) {
  const exp = Math.floor(Date.now() / 1000) + 24 * 3600;
  const user = { id: userId, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString(), ...extra };
  const access_token = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: userId, role: 'authenticated', aud: 'authenticated', exp, session_id: randomUUID(), ...claims })}.c2ln`;
  return { access_token, refresh_token: `refresh-${userId}`, token_type: 'bearer', expires_in: 24 * 3600, expires_at: exp, user };
}

export function userOf(req) {
  const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub ?? null;
  } catch {
    return null;
  }
}

export async function startServer({ port, webRoot, handlers = {} }) {
  const state = { handlers, log: [], down: false };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    };
    const reply = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...cors });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (req.method === 'OPTIONS') return reply(204);

    const route = /^\/(rest|auth|functions)\/v1\/(.*)$/.exec(url.pathname);
    if (!route) return sendFile(res, webRoot, url.pathname);

    if (state.down) return req.socket.destroy(); // the server can't be reached

    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {}
    const [, area, rest] = route;
    const h = state.handlers;

    try {
      if (area === 'auth') {
        const own = h.auth?.[rest];
        if (own) return reply(200, await own(body, req));
        if (rest === 'signup') return reply(200, makeSession(undefined, { is_anonymous: true }));
        if (rest === 'token') return reply(200, makeSession(String(body.refresh_token ?? '').replace('refresh-', '') || undefined));
        if (rest === 'user') return reply(200, makeSession(userOf(req)).user);
        if (rest === 'logout') return reply(204);
        return reply(404, { message: `sim: no auth ${rest}` });
      }
      if (area === 'rest' && rest.startsWith('rpc/')) {
        const name = rest.slice(4);
        const entry = { kind: 'rpc', name, args: body, user: userOf(req), at: Date.now() };
        state.log.push(entry);
        const fn = h.rpc?.[name];
        if (!fn && !h.anyRpc) return reply(404, { code: 'PGRST202', message: `sim: no rpc ${name}` });
        const data = fn ? await fn(body, entry.user, req) : await h.anyRpc(name, body, entry.user, req);
        return data === undefined || data === null ? reply(204) : reply(200, data);
      }
      if (area === 'functions') {
        state.log.push({ kind: 'fn', name: rest, args: body, user: userOf(req), at: Date.now() });
        const fn = h.fn?.[rest];
        if (!fn && !h.anyFn) return reply(404, { error: `sim: no function ${rest}` });
        const out = fn ? await fn(body, req) : await h.anyFn(rest, body, req);
        return out && typeof out.status === 'number' && 'body' in out ? reply(out.status, out.body) : reply(200, out);
      }
      state.log.push({ kind: 'table', name: rest, args: url.search, at: Date.now() });
      const rows = (await h.table?.[rest]?.(url)) ?? [];
      // .single() asks for one object instead of a list.
      const one = (req.headers.accept ?? '').includes('pgrst.object');
      return reply(200, one && Array.isArray(rows) ? rows[0] : rows);
    } catch (e) {
      const status = e.status ?? 400;
      // Login errors have their own shape (error_code, msg).
      if (area === 'auth') return reply(status, { code: status, error_code: e.code, msg: e.message });
      return reply(status, { code: e.code ?? 'P0001', message: e.message });
    }
  });
  // Realtime (instant "Call me") is not simulated: the apps fall back to polling.
  // With api.holdRtc, a call-server connection (/rtc) is accepted and then left
  // waiting, as with a LiveKit server that never answers.
  const held = new Set();
  server.on('upgrade', (req, socket) => {
    if (api.holdRtc && req.url.startsWith('/rtc')) {
      held.add(socket);
      socket.on('error', () => {});
      return;
    }
    socket.destroy();
  });

  await new Promise((ok, bad) => server.once('error', bad).listen(port, '127.0.0.1', ok));

  const api = {
    url: `http://127.0.0.1:${server.address().port}`,
    log: state.log,
    state,
    calls: (name) => state.log.filter((l) => l.name === name),
    async close() {
      held.forEach((s) => s.destroy());
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
    },
  };
  return api;
}

function sendFile(res, root, pathname) {
  if (!root) {
    res.writeHead(404);
    return res.end();
  }
  let file = join(root, normalize(decodeURIComponent(pathname)));
  if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html');
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
}
