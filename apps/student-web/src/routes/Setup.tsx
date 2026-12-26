// First start only: a super user makes an 8-digit pairing code in the Super app.
import { createSignal } from 'solid-js';
import { Button, Center, Message, Panel } from '../components/ui.tsx';
import { kiosk, pairError } from '../lib/app.ts';

export default function Setup() {
  const [code, setCode] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  async function register() {
    if (code().length !== 8 || busy()) return;
    setBusy(true);
    setError(null);
    // Asked now, while the operator is here: otherwise the browser's question
    // first appears in the middle of a student's first call.
    await navigator.mediaDevices
      ?.getUserMedia({ audio: true, video: true })
      .then((stream) => stream.getTracks().forEach((track) => track.stop()))
      .catch(() => {});
    setError(await kiosk.pair(code()));
    setBusy(false);
  }

  return (
    <Center>
      <Panel>
        <h1 class="text-[28px] font-extrabold">Set up this kiosk</h1>
        <p class="mt-2 mb-5 text-base text-muted">
          Ask a super user to open this kiosk in the Super app and tap "Make pairing code". Type the 8-digit code below.
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void register();
          }}
        >
          <input
            class="w-full rounded-xl border-2 border-primary bg-white py-4 text-center text-4xl font-extrabold tracking-[6px]"
            value={code().length > 4 ? `${code().slice(0, 4)} ${code().slice(4)}` : code()}
            onInput={(event) => {
              setCode(event.currentTarget.value.replace(/\D/g, '').slice(0, 8));
              event.currentTarget.value = code().length > 4 ? `${code().slice(0, 4)} ${code().slice(4)}` : code();
            }}
            placeholder="0000 0000"
            inputmode="numeric"
            autocomplete="off"
            disabled={busy()}
          />
          <Message text={error() ?? pairError()} />
          <Button title="Register this kiosk" onClick={register} disabled={code().length !== 8} busy={busy()} />
        </form>
      </Panel>
    </Center>
  );
}
