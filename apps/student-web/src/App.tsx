import { createEffect, lazy, onMount, Match, Show, Suspense, Switch } from 'solid-js';
import Maintenance from './components/Maintenance.tsx';
import NoticeBanner from './components/NoticeBanner.tsx';
import { Button, Center, SecretTap } from './components/ui.tsx';
import { kiosk, kioskStatus, maintenance, screen, session, sessionState, toast } from './lib/app.ts';
import { IDLE_WARNING_SECONDS } from './lib/session.ts';
import { watchForUpdates } from './lib/updates.ts';
import Home from './routes/Home.tsx';
import Login from './routes/Login.tsx';
import Notifications from './routes/Notifications.tsx';
import Setup from './routes/Setup.tsx';

// Video calling is the big part: loaded on the first call (and kept for offline).
const loadCall = () => import('./routes/Call.tsx');
// The video library is the big download, so it is fetched with the screen.
const loadCallParts = () => Promise.all([loadCall(), import('./components/CallMedia.tsx')]);
const Call = lazy(loadCall);

export default function App() {
  const state = () => kioskStatus().state;
  const loggedIn = () => state() === 'ready' && !!sessionState().session;
  const call = () => {
    const s = screen();
    return s.name === 'call' ? s : null;
  };

  // Once someone is logged in, fetch the call screen before it is needed.
  createEffect(() => loggedIn() && void loadCallParts().catch(() => {}));

  onMount(() =>
    watchForUpdates(
      () => state() === 'ready' && !sessionState().restoring && !sessionState().session && maintenance() === 'closed',
    ),
  );

  const loading = (
    <Center>
      <p class="text-lg text-muted">Loading…</p>
    </Center>
  );

  return (
    <>
      <Switch>
        <Match when={state() === 'loading' || (state() === 'ready' && sessionState().restoring)}>{loading}</Match>
        <Match when={state() === 'error'}>
          <Center>
            <SecretTap>
              <h1 class="text-[26px] font-extrabold">No connection</h1>
            </SecretTap>
            <p class="text-base text-muted">{(kioskStatus() as { message: string }).message}</p>
            <div class="w-[260px]">
              <Button title="Try again" onClick={() => void kiosk.refresh()} />
            </div>
          </Center>
        </Match>
        <Match when={state() === 'disabled'}>
          <Center>
            <SecretTap>
              <h1 class="text-[26px] font-extrabold">This kiosk is switched off</h1>
            </SecretTap>
            <p class="text-base text-muted">{(kioskStatus() as { kioskName: string }).kioskName} · Please see the operator.</p>
          </Center>
        </Match>
        <Match when={state() === 'unpaired'}>
          <Setup />
        </Match>
        <Match when={!loggedIn()}>
          <Login />
        </Match>
        <Match when={call()} keyed>
          {(target) => (
            <Suspense fallback={loading}>
              <Call slot={target.slot} type={target.type} />
            </Suspense>
          )}
        </Match>
        <Match when={screen().name === 'messages'}>
          <Notifications />
        </Match>
        <Match when={true}>
          <Home />
        </Match>
      </Switch>

      {/* "Still there?" just before the automatic logout */}
      <Show when={loggedIn() && sessionState().secondsLeft <= IDLE_WARNING_SECONDS}>
        {/* A tap anywhere on it only closes the warning, never presses what is under it. */}
        <div class="fixed inset-0 z-30 flex items-center justify-center bg-ink/55 p-6" onClick={() => session.touched()}>
          <div class="flex w-full max-w-[420px] flex-col items-center gap-2 rounded-2xl bg-white p-7 text-center">
            <h2 class="text-[26px] font-extrabold">Still there?</h2>
            <p class="text-base text-muted">You will be logged out in {sessionState().secondsLeft} seconds.</p>
            <div class="w-[260px]">
              <Button title="I'm still here" onClick={() => session.touched()} />
            </div>
          </div>
        </div>
      </Show>

      <NoticeBanner />
      <Maintenance />
      <Show when={toast()}>
        <p role="status" class="fixed inset-x-6 bottom-6 z-50 mx-auto w-fit rounded-full bg-ink px-5 py-3 text-base font-bold text-white">
          {toast()}
        </p>
      </Show>
    </>
  );
}
