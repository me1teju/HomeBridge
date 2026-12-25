// Student login. How, is set per kiosk by a super user: typed ID, card, or both.
import CreditCard from 'lucide-solid/icons/credit-card';
import { createEffect, createSignal, on, Show } from 'solid-js';
import Keypad from '../components/Keypad.tsx';
import { Button, Center, Message, Panel, SecretTap } from '../components/ui.tsx';
import { pressKey } from '../lib/keypad.ts';
import { cardError, cardReads, kioskStatus, nfcOn, nfcSupported, session, sessionState, setCardError, startNfc } from '../lib/app.ts';

export default function Login() {
  const [code, setCode] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const status = () => {
    const s = kioskStatus();
    return s.state === 'ready' ? s : null;
  };
  const showId = () => status()?.loginMode !== 'card';
  const showCard = () => status()?.loginMode !== 'id';
  // Touch screens get the keys on the page; anything else can switch them on.
  const [keys, setKeys] = createSignal(window.matchMedia('(pointer: coarse)').matches);
  // A card reader types too: empty the box it typed into.
  createEffect(on(cardReads, () => setCode(''), { defer: true }));

  async function login() {
    if (!code().trim() || busy()) return;
    setBusy(true);
    setError(null);
    setCardError(null);
    const problem = await session.login(code());
    setBusy(false);
    if (problem) setError(problem);
    else setCode('');
  }

  return (
    <Center>
      <Panel class={showId() && keys() ? '!max-w-[620px]' : ''}>
        <SecretTap>
          <p class="text-base font-extrabold tracking-wide text-primary">Hello Bheta</p>
        </SecretTap>
        <h1 class="mt-1 text-[30px] font-extrabold">Call your family</h1>
        <Show when={showCard()}>
          <div class="mt-6 flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-primary p-5 text-center">
            <CreditCard size={36} class="text-primary" />
            <p class="text-2xl font-extrabold">Tap your card on the reader</p>
            <p class="text-[15px] text-muted">Press Log out when you finish.</p>
            <Show when={nfcSupported && !nfcOn()}>
              <Button title="Turn on the card reader" secondary onClick={startNfc} />
            </Show>
            <Message text={cardError()} />
          </div>
        </Show>
        <Show when={showCard() && showId()}>
          <p class="mt-4 text-center text-[15px] font-bold text-muted">or</p>
        </Show>
        <Show when={showId()}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void login();
            }}
          >
            <label for="student-id" class="mt-6 mb-2 block text-base font-semibold text-muted">
              Type your student ID
            </label>
            <input
              id="student-id"
              class="w-full rounded-xl border-2 border-primary bg-white p-4 text-center text-3xl font-extrabold tracking-[2px]"
              value={code()}
              onInput={(event) => {
                setCode(event.currentTarget.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''));
                event.currentTarget.value = code();
              }}
              autocapitalize="characters"
              autocomplete="off"
              inputmode={keys() ? 'none' : 'text'}
              spellcheck={false}
              maxlength={20}
              disabled={busy()}
            />
            <Message text={error()} />
            <Show when={keys()}>
              <Keypad onKey={(key) => setCode(pressKey(code(), key))} disabled={busy()} />
            </Show>
            <Button title="Log in" onClick={login} disabled={!code().trim()} busy={busy()} />
          </form>
          <button type="button" class="mt-3 w-full text-[15px] font-bold text-primary" onClick={() => setKeys(!keys())}>
            {keys() ? 'Hide on-screen keys' : 'Show on-screen keys'}
          </button>
        </Show>
        <Message text={error() || code() || cardError() ? null : sessionState().endedMessage} />
      </Panel>
      <p class="mt-3 text-[13px] text-muted">{status()?.kioskName}</p>
      <p class="text-xs text-muted">v{__APP_VERSION__}</p>
    </Center>
  );
}
