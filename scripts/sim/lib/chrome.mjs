// A very small driver for the Chrome already installed on this computer
// (DevTools protocol over Node's own WebSocket, so nothing to install).
// Camera and microphone are Chrome's built-in fake ones.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME =
  process.env.CHROME_BIN ??
  ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome() {
  if (!CHROME) throw new Error('Chrome not found. Set CHROME_BIN to its path.');
  const profile = mkdtempSync(join(tmpdir(), 'hb-chrome-'));
  const proc = spawn(
    CHROME,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=420,900',
      // Keep timers running normally in pages that are not in front.
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; !existsSync(portFile) || !readFileSync(portFile, 'utf8').includes('\n'); i++) {
    if (i > 100) throw new Error('Chrome did not start');
    await sleep(100);
  }
  const [port, path] = readFileSync(portFile, 'utf8').split('\n');
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((ok, bad) => {
    ws.onopen = ok;
    ws.onerror = () => bad(new Error('Cannot connect to Chrome'));
  });

  let nextId = 0;
  const waiting = new Map();
  const listeners = new Map(); // sessionId → handler
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id !== undefined) {
      const w = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) w.bad(new Error(`${w.method}: ${msg.error.message}`));
      else w.ok(msg.result);
    } else {
      listeners.get(msg.sessionId)?.(msg);
    }
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((ok, bad) => {
      const id = ++nextId;
      waiting.set(id, { ok, bad, method });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });

  // Each "phone" is its own browser context: separate saved login and storage.
  async function newPhone(url) {
    const { browserContextId } = await send('Target.createBrowserContext');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const cdp = (method, params) => send(method, params, sessionId);
    const logs = [];
    listeners.set(sessionId, ({ method, params }) => {
      if (method === 'Runtime.consoleAPICalled')
        logs.push(`${params.type}: ${params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
      if (method === 'Runtime.exceptionThrown')
        logs.push(`uncaught: ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}`);
      // "Are you sure?" boxes: press OK.
      if (method === 'Page.javascriptDialogOpening') cdp('Page.handleJavaScriptDialog', { accept: true });
    });
    await cdp('Page.enable');
    await cdp('Runtime.enable');
    await cdp('Network.enable');
    await cdp('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: false });
    // A clock the test can push forward, to skip 2-minute and 45-second waits.
    await cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const real = Date.now.bind(Date);
        window.__skew = Number(sessionStorage.getItem('__skew') || 0);
        Date.now = () => real() + window.__skew;
      })();`,
    });

    async function evaluate(expression) {
      const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    }
    const text = () => evaluate('document.body?.innerText ?? ""');

    async function waitFor(what, { timeout = 15000 } = {}) {
      const test = what instanceof RegExp ? (t) => what.test(t) : (t) => t.includes(what);
      const end = Date.now() + timeout;
      let seen = '';
      while (Date.now() < end) {
        seen = await text().catch(() => '');
        if (test(seen)) return seen;
        await sleep(100);
      }
      throw new Error(`Never saw ${what} on screen. Screen shows:\n${seen}`);
    }

    // Tap the element whose own text is exactly `label` (the last one drawn wins,
    // so a button in a pop-up beats one underneath).
    async function tap(label, { timeout = 10000, nth } = {}) {
      const end = Date.now() + timeout;
      for (;;) {
        const at = await evaluate(`(() => {
          const all = [...document.querySelectorAll('div,span,button,input,a')].filter((e) =>
            (e.innerText ?? '').trim() === ${JSON.stringify(label)} && !e.closest('[aria-hidden="true"]'));
          const leaves = all.filter((e) => !all.some((o) => o !== e && e.contains(o)));
          const el = leaves.at(${nth ?? -1});
          if (!el) return null;
          el.scrollIntoView({ block: 'center' });
          const r = el.getBoundingClientRect();
          return r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
        })()`);
        if (at) {
          for (const type of ['mousePressed', 'mouseReleased'])
            await cdp('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
          return;
        }
        if (Date.now() > end) throw new Error(`No "${label}" to tap. Screen shows:\n${await text()}`);
        await sleep(100);
      }
    }

    // Types into the input with this placeholder, or the first one (placeholder = null).
    async function type(placeholder, value) {
      const selector = JSON.stringify(placeholder ? `input[placeholder="${placeholder}"]` : 'input');
      const end = Date.now() + 10000;
      while (!(await evaluate(`!!document.querySelector(${selector})`))) {
        if (Date.now() > end) throw new Error(`No input ${selector}. Screen shows:\n${await text()}`);
        await sleep(100);
      }
      await evaluate(`document.querySelector(${selector}).focus()`);
      await cdp('Input.insertText', { text: value });
    }

    const phone = {
      logs,
      evaluate,
      text,
      waitFor,
      tap,
      type,
      // Types into whatever box is selected now.
      async insert(value) {
        await cdp('Input.insertText', { text: value });
      },
      async open(to) {
        await cdp('Page.navigate', { url: to });
      },
      // Move this phone's clock forward.
      async skip(seconds) {
        await evaluate(`window.__skew += ${seconds * 1000}; sessionStorage.setItem('__skew', window.__skew)`);
      },
      // Cut or restore this phone's internet (requests fail; open media is not cut).
      async offline(on) {
        await cdp('Network.emulateNetworkConditions', {
          offline: on,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        });
      },
      async screenshot() {
        return (await cdp('Page.captureScreenshot', { format: 'png' })).data;
      },
      // Like swiping the app away: the page vanishes without saying goodbye.
      async kill() {
        await send('Target.closeTarget', { targetId });
      },
      async close() {
        await send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
      },
    };
    if (url) await phone.open(url);
    return phone;
  }

  return {
    newPhone,
    async close() {
      await send('Browser.close').catch(() => {});
      proc.kill();
      await sleep(200);
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
