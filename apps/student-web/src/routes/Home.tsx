// After login: balance, contacts (up to 5), messages, log out.
import Bell from 'lucide-solid/icons/bell';
import BellRing from 'lucide-solid/icons/bell-ring';
import Phone from 'lucide-solid/icons/phone';
import Video from 'lucide-solid/icons/video';
import { createMemo, Index, Show } from 'solid-js';
import { openCall, session, sessionState, setScreen } from '../lib/app.ts';
import { LOW_BALANCE } from '../lib/callRules.ts';
import { isFree, prettyPhone, prettyTokens, priceLine } from '../lib/format.ts';

/** Only if the server sends no prices. */
const FALLBACK_PRICES = { video: 2.5, audio: 2, free: false };

export default function Home() {
  const current = () => sessionState().session!;
  const balance = () => Number(current().student.balance);
  const prices = () => current().prices ?? FALLBACK_PRICES;
  const low = () => balance() < LOW_BALANCE && !isFree(prices());
  const unread = () => Number(current().unread ?? 0);
  const contacts = createMemo(() => [...current().contacts].sort((a, b) => a.slot - b.slot));

  return (
    <main class="h-full overflow-y-auto">
      <div class="mx-auto w-full max-w-[640px] p-5">
        <header class="mb-4 flex items-center">
          <div class="flex-1">
            <h1 class="text-[26px] font-extrabold">Hello, {current().student.name}</h1>
            <p class="text-[15px] text-muted">ID: {current().student.code}</p>
          </div>
          <button
            type="button"
            class="rounded-xl border border-line bg-white px-[18px] py-3 text-base font-bold text-danger"
            onClick={() => void session.logout()}
          >
            Log out
          </button>
        </header>

        <section class={`rounded-xl border p-5 ${low() ? 'border-[#f3c4c4] bg-danger-bg' : 'border-line bg-white'}`}>
          <p class="text-[15px] font-semibold text-muted">Your balance</p>
          <p class={`text-5xl font-extrabold ${low() ? 'text-danger' : 'text-primary'}`}>
            {prettyTokens(balance())} <span class="text-xl font-semibold text-muted">tokens</span>
          </p>
          <p class="mt-1 text-[13px] text-muted">{priceLine(prices())}</p>
          <Show when={low()}>
            <p class="mt-2.5 text-[15px] font-bold text-danger">Balance is low. Please recharge with the operator.</p>
          </Show>
        </section>

        <button
          type="button"
          class={`mt-3.5 flex w-full items-center gap-2.5 rounded-xl border p-4 text-[17px] font-bold ${
            unread() > 0 ? 'border-primary bg-primary text-white' : 'border-line bg-white text-muted'
          }`}
          onClick={() => setScreen({ name: 'messages' })}
        >
          <Show when={unread() > 0} fallback={<Bell size={24} />}>
            <BellRing size={24} />
          </Show>
          {unread() > 0 ? `${unread()} new message${unread() === 1 ? '' : 's'}` : 'No new messages'}
        </button>

        <h2 class="mt-6 mb-2.5 text-lg font-extrabold">Your contacts</h2>
        <Show
          when={contacts().length}
          fallback={
            <p class="rounded-xl border border-line bg-[#f8f9fb] p-4 text-[15px] text-muted">
              No contacts added yet. Ask the operator to add one.
            </p>
          }
        >
          <Index each={contacts()}>
            {(contact) => (
              <div class="mb-2.5 flex items-center gap-3.5 rounded-xl border border-line bg-white p-4">
                <div class="flex size-[52px] shrink-0 items-center justify-center rounded-full bg-tint text-[22px] font-extrabold text-primary">
                  {contact().name.slice(0, 1).toUpperCase()}
                </div>
                <div class="min-w-0 flex-1">
                  <p class="text-[13px] font-semibold text-muted">Contact {contact().slot}</p>
                  <p class="truncate text-xl font-extrabold">{contact().name}</p>
                  <Show when={contact().phone}>
                    <p class="text-[15px] tracking-wide text-muted">{prettyPhone(contact().phone!)}</p>
                  </Show>
                </div>
                <div class="flex flex-col gap-2">
                  {/* Greyed out when the balance can't pay the first minute. */}
                  <button
                    type="button"
                    class="flex min-w-[120px] items-center justify-center gap-2 rounded-xl bg-success px-4 py-3 text-[17px] font-extrabold text-white disabled:opacity-35"
                    disabled={balance() < Number(prices().video)}
                    onClick={() => openCall(contact().slot, 'video')}
                  >
                    <Video size={22} /> Video
                  </button>
                  <button
                    type="button"
                    class="flex min-w-[120px] items-center justify-center gap-2 rounded-xl bg-tint px-4 py-3 text-[17px] font-extrabold text-primary disabled:opacity-35"
                    disabled={balance() < Number(prices().audio)}
                    onClick={() => openCall(contact().slot, 'audio')}
                  >
                    <Phone size={22} /> Audio
                  </button>
                </div>
              </div>
            )}
          </Index>
        </Show>
      </div>
    </main>
  );
}
