// The call screen. The server decides everything about money; this shows it.
import { createEffect, createMemo, createSignal, ErrorBoundary, For, lazy, on, onCleanup, onMount, Show, Suspense } from 'solid-js';
import { Center } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { session, sessionState, setScreen } from '../lib/app.ts';
import { createCall, type CallType } from '../lib/call.ts';
import { endView, LOW_BALANCE, MAX_FAMILY_IN_CALL, peopleView, RING_SECONDS, STATE_TEXT } from '../lib/callRules.ts';
import { clock, prettyTokens } from '../lib/format.ts';
import { startRingback, stopRingback } from '../lib/ringback.ts';

const CallMedia = lazy(() => import('../components/CallMedia.tsx'));

// A failed download of the video code is remembered by the browser until a reload.
let reloadNeeded = false;
const goHome = () => (reloadNeeded ? location.reload() : void setScreen({ name: 'home' }));

export default function Call(props: { slot: number; type: CallType }) {
  const [version, setVersion] = createSignal(0);
  const call = createCall({
    api: api.kiosk,
    sessionId: session.state().session!.id,
    slot: props.slot,
    type: props.type,
    now: Date.now,
    onChange: () => void setVersion((v) => v + 1),
  });
  const state = () => (version(), call.state());

  const [picking, setPicking] = createSignal(false);
  const [addError, setAddError] = createSignal<string | null>(null);
  const [showControls, setShowControls] = createSignal(true);

  // The 2-minute logout waits only while a call is starting or running: not on an
  // error or summary screen that the student may have walked away from.
  const inProgress = createMemo(() => (version(), call.inProgress()));
  createEffect(() => session.setInCall(inProgress()));

  onMount(() => {
    void call.start();
    const timer = setInterval(() => call.tick(), 500);
    const stopEvents = session.onServerEvent((event) => event.type === 'call_status' && void call.poll());
    onCleanup(() => {
      clearInterval(timer);
      stopEvents();
      stopRingback();
      call.dispose();
      session.setInCall(false); // after this screen, the 2 minutes count again
      void session.refresh(); // the new balance
    });
  });

  const status = () => state().status;
  const connected = () => status()?.status === 'connected';
  const ringing = createMemo(() => state().phase === 'live' && !connected());
  createEffect(() => (ringing() ? void startRingback() : stopRingback()));

  // After the call: back to the contacts by itself. At once if the student ended it.
  const over = createMemo(() => state().phase === 'over');
  createEffect(
    on(over, (isOver) => {
      if (!isOver) return;
      const studentEnded = endView(call.state().status!, { contactName: '', lost: null, now: Date.now() }).studentEnded;
      const timer = setTimeout(goHome, studentEnded ? 500 : 4000);
      onCleanup(() => clearTimeout(timer));
    }),
  );

  /** The red button. If the call is already ending it just leaves the screen. */
  const pressEnd = () => (!state().call || call.ending() ? goHome() : void call.hangUp('hung_up'));

  async function add(slot: number) {
    setAddError(null);
    const problem = await call.add(slot);
    if (problem) setAddError(problem);
    else setPicking(false);
  }

  const people = () => peopleView(status()?.participants ?? [], sessionState().session?.contacts ?? []);
  const talkSeconds = () => {
    const s = status();
    version();
    return connected() && s?.connected_at ? (Date.now() + state().offset - new Date(s.connected_at).getTime()) / 1000 : 0;
  };
  const ringLeft = () => (version(), Math.ceil(RING_SECONDS - (Date.now() - state().startedAt) / 1000));
  // Price 0 when the call started: no balance warnings.
  const free = () => !!status() && Number(status()!.base_rate ?? status()!.rate) === 0;
  const low = () => !!status() && !free() && Number(status()!.balance) <= LOW_BALANCE;
  const paidSeconds = () => {
    const s = status();
    return s?.paid_until && s.connected_at ? (new Date(s.paid_until).getTime() - new Date(s.connected_at).getTime()) / 1000 : 0;
  };

  const Dark = (p: { children: any }) => (
    <div class="h-full bg-ink text-white">
      <Center>{p.children}</Center>
    </div>
  );
  const WhiteButton = (p: { title: string; onClick: () => void }) => (
    <button type="button" class="mt-5 rounded-xl bg-white px-10 py-3.5 text-lg font-extrabold text-primary" onClick={() => p.onClick()}>
      {p.title}
    </button>
  );

  const ended = () => endView(status()!, { contactName: state().call!.contact_name, lost: state().lost, now: Date.now() });

  return (
    <Show
      when={state().phase === 'live'}
      fallback={
        <Show
          when={state().phase === 'over'}
          fallback={
            <Show
              when={state().phase === 'ending'}
              fallback={
            <Show
              when={state().phase === 'error'}
              fallback={
                <Dark>
                  <p class="text-lg text-[#dfe7ff]">Starting the call…</p>
                  <WhiteButton title="Cancel" onClick={goHome} />
                </Dark>
              }
            >
              <Dark>
                <h1 class="text-[28px] font-extrabold">Can't call right now</h1>
                <p class="text-lg text-[#dfe7ff]">{state().error}</p>
                <WhiteButton title="Back" onClick={goHome} />
              </Dark>
            </Show>
              }
            >
              <Dark>
                <p class="text-lg text-[#dfe7ff]">Ending the call…</p>
                <WhiteButton title="Back" onClick={goHome} />
              </Dark>
            </Show>
          }
        >
          <Dark>
            <h1 class="text-[28px] font-extrabold">{ended().title}</h1>
            <p class="text-lg text-[#dfe7ff]">{ended().detail}</p>
            <p class="mt-1.5 text-xl font-bold">{ended().balance}</p>
            <Show when={!ended().studentEnded}>
              <WhiteButton title="OK" onClick={goHome} />
            </Show>
          </Dark>
        </Show>
      }
    >
      <div class="relative h-full overflow-hidden text-white">
        <ErrorBoundary
          fallback={() => {
            reloadNeeded = true;
            void call.mediaFailed('Could not load the call. Please try again.');
            return <div class="h-full bg-ink" />;
          }}
        >
        <Suspense
          fallback={
            <div class="flex h-full items-end justify-center bg-ink pb-8">
              <button type="button" class="rounded-full bg-danger px-10 py-4 text-lg font-extrabold" onClick={pressEnd}>
                End call
              </button>
            </div>
          }
        >
          <CallMedia
            serverUrl={state().call!.livekit_url}
            token={state().call!.token}
            video={state().call!.call_type === 'video'}
            contactName={state().call!.contact_name}
            onDisconnected={() => void call.hangUp('hung_up')}
            onFailed={(message) => void call.mediaFailed(message)}
            onHangUp={pressEnd}
            onLostChange={call.lostNames}
            showControls={showControls()}
            onTap={() => setShowControls(!showControls())}
          />
        </Suspense>
        </ErrorBoundary>

        <div class="pointer-events-none absolute inset-x-0 top-0 bg-black/35 p-5">
          <div class="flex items-center gap-2.5">
            <h1 class="min-w-0 flex-1 truncate text-[26px] font-extrabold">
              {people().conference ? 'Conference call' : state().call!.contact_name}
            </h1>
            <Show when={status() && people().addable.length > 0}>
              <button
                type="button"
                class="pointer-events-auto rounded-full bg-white px-3.5 py-2 text-[15px] font-extrabold text-primary"
                onClick={() => {
                  setAddError(null);
                  setPicking(true);
                }}
              >
                + Add person
              </button>
            </Show>
          </div>
          <Show when={people().full}>
            <p class="text-sm font-bold text-[#dfe7ff]">Call is full ({MAX_FAMILY_IN_CALL} family members)</p>
          </Show>
          <p class="text-lg text-[#dfe7ff]">
            {connected()
              ? `${state().call!.call_type === 'video' ? 'Video' : 'Audio'} call · ${clock(talkSeconds())}`
              : `Ringing… ${clock(ringLeft())} left`}
          </p>
          <Show when={!connected() && !people().conference && people().people[0]?.state === 'ringing' && people().people[0]?.on_other_call}>
            <p class="mt-2.5 rounded-[10px] bg-danger p-2.5 text-[15px] font-bold">
              {people().people[0].name} is on another call right now. Still ringing…
            </p>
          </Show>
          <Show when={status()}>
            <p class={`mt-1.5 text-base font-semibold ${low() ? 'text-[#ffb4b4]' : 'text-[#dfe7ff]'}`}>
              {free() ? 'Free call' : `${prettyTokens(status()!.balance)} tokens left · ${prettyTokens(status()!.rate)}/min`}
            </p>
          </Show>
          <Show when={low() && connected()}>
            <p class="mt-2.5 rounded-[10px] bg-danger p-2.5 text-[15px] font-bold">
              {status()!.can_pay_next_minute
                ? 'Low balance: the call will end when your tokens run out.'
                : `No tokens left: the call ends at ${clock(paidSeconds())}.`}
            </p>
          </Show>
          <Show when={people().conference}>
            <div class="mt-2.5 flex flex-wrap gap-1.5">
              <For each={people().people}>
                {(p) => (
                  <span class={`rounded-full px-2.5 py-1 text-sm font-semibold ${p.state === 'in_call' ? 'bg-success' : 'bg-white/15'}`}>
                    {p.name} · {p.state === 'ringing' && p.on_other_call ? 'on another call, ringing…' : STATE_TEXT[p.state]}
                  </span>
                )}
              </For>
            </div>
          </Show>
        </div>

        <Show when={picking()}>
          <div class="absolute inset-0 flex items-center justify-center bg-black/55 p-5">
            <div class="w-full max-w-[420px] rounded-2xl bg-white p-[18px] text-ink">
              <h2 class="text-xl font-extrabold">Add someone to this call</h2>
              <p class="mb-1.5 text-sm text-muted">
                {free()
                  ? 'This call is free, also for everyone you add.'
                  : `Each person costs ${prettyTokens(status()?.base_rate ?? status()?.rate ?? 0)} tokens a minute, counted from the moment they answer. Now the call costs ${prettyTokens(status()?.rate ?? 0)} tokens a minute; with one more person it costs ${prettyTokens(Number(status()?.rate ?? 0) + Number(status()?.base_rate ?? status()?.rate ?? 0))} tokens a minute.`}
              </p>
              <For each={people().addable}>
                {(contact) => (
                  <button
                    type="button"
                    class="flex w-full items-center gap-3 border-t border-line py-2.5 text-left disabled:opacity-60"
                    disabled={state().adding !== null}
                    onClick={() => void add(contact.slot)}
                  >
                    <span class="flex size-[42px] items-center justify-center rounded-full bg-tint text-lg font-extrabold text-primary">
                      {contact.name.slice(0, 1).toUpperCase()}
                    </span>
                    <span class="flex-1 text-[17px] font-semibold">{contact.name}</span>
                    <span class="text-base font-extrabold text-success">{state().adding === contact.slot ? '…' : 'Call'}</span>
                  </button>
                )}
              </For>
              <Show when={addError()}>
                <p class="mt-1 text-sm text-danger">{addError()}</p>
              </Show>
              <button
                type="button"
                class="mt-2 w-full py-2.5 text-base font-bold text-muted"
                disabled={state().adding !== null}
                onClick={() => setPicking(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </Show>
      </div>
    </Show>
  );
}
