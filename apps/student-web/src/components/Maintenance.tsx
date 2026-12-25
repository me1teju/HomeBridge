// Hidden operator screen (5 taps on the title): PIN, then a few checks.
// A web page can't lock or unlock the computer: that is the kiosk browser's job.
import { createSignal, For, Show } from 'solid-js';
import { api } from '../lib/api.ts';
import { kiosk, maintenance, pinGate, session, setMaintenance, unlocks } from '../lib/app.ts';
import { Button, Message } from './ui.tsx';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', 'OK'];

export default function Maintenance() {
  return (
    <Show when={maintenance() !== 'closed'}>
      <div class="fixed inset-0 z-40 flex items-center justify-center overflow-y-auto bg-ink/70 p-5">
        <div class="w-full max-w-[360px] rounded-[18px] bg-white p-[22px] text-center">
          <Show when={maintenance() === 'open'} fallback={<PinPad />}>
            <Tools />
          </Show>
        </div>
      </div>
    </Show>
  );
}

function PinPad() {
  const [pin, setPin] = createSignal('');
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);

  async function ok() {
    if (pin().length < 4 || busy()) return;
    setBusy(true);
    const problem = await pinGate.tryPin(pin());
    setBusy(false);
    setPin('');
    setError(problem);
    if (problem) return;
    setMaintenance('open');
    void unlocks.add();
  }

  return (
    <>
      <h2 class="text-[22px] font-extrabold">Operator unlock</h2>
      <p class="mt-1 text-sm text-muted">Type this kiosk's unlock PIN.</p>
      <p class="my-3 min-h-9 text-[28px] tracking-[6px]">{'●'.repeat(pin().length)}</p>
      <Message text={error()} />
      <div class="mt-2 grid grid-cols-3 gap-2.5">
        <For each={KEYS}>
          {(key) => (
            <button
              type="button"
              disabled={busy()}
              class={`h-[60px] rounded-xl text-[22px] font-bold ${key === 'OK' ? 'bg-primary text-white' : 'bg-page'}`}
              onClick={() => {
                setError(null);
                if (key === 'C') setPin('');
                else if (key === 'OK') void ok();
                else if (pin().length < 8) setPin(pin() + key);
              }}
            >
              {key}
            </button>
          )}
        </For>
      </div>
      <button type="button" class="mt-3.5 p-2 text-base font-bold text-muted" onClick={() => setMaintenance('closed')}>
        Cancel
      </button>
    </>
  );
}

function Tools() {
  const [result, setResult] = createSignal<string | null>(null);
  const [sure, setSure] = createSignal(false);

  async function testCamera() {
    setResult('Checking…');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      stream.getTracks().forEach((track) => track.stop());
      setResult('Camera and microphone work.');
    } catch {
      setResult('Camera or microphone is blocked or missing. Allow them in the browser settings.');
    }
  }

  async function forget() {
    if (!sure()) return setSure(true);
    await session.logout();
    await api.auth.signOut();
    setMaintenance('closed');
    location.reload();
  }

  return (
    <>
      <h2 class="text-[22px] font-extrabold">Maintenance</h2>
      <p class="mt-1 text-sm text-muted">{kiosk.state().status.state === 'ready' ? 'This kiosk is working.' : 'This kiosk needs attention.'}</p>
      <Button secondary title="Full screen" onClick={() => void document.documentElement.requestFullscreen?.().catch(() => {})} />
      <Button secondary title="Test camera and microphone" onClick={testCamera} />
      <Show when={result()}>
        <p class="mt-2 text-sm text-muted">{result()}</p>
      </Show>
      <Button secondary title="Reload" onClick={() => location.reload()} />
      <Button secondary title={sure() ? 'Tap again to forget this kiosk' : 'Forget this kiosk'} class="!text-danger" onClick={forget} />
      <Show when={sure()}>
        <p class="mt-2 text-sm text-muted">It will need a new pairing code from a super user.</p>
      </Show>
      <Button title="Close" onClick={() => setMaintenance('closed')} />
    </>
  );
}
