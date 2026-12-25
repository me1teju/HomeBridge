// "Call me" messages from parents, the last 7 days.
import PhoneIncoming from 'lucide-solid/icons/phone-incoming';
import { For, onMount, Show } from 'solid-js';
import { api } from '../lib/api.ts';
import { session, sessionState, setScreen } from '../lib/app.ts';
import { ago, noticeText } from '../lib/format.ts';

export default function Notifications() {
  // The ones that were new stay marked until the screen closes.
  const wasNew = new Set((session.state().session?.notifications ?? []).filter((n) => !n.read).map((n) => n.id));
  onMount(async () => {
    const id = session.state().session?.id;
    if (id) await api.kiosk.markNoticesRead(id);
    await session.refresh();
  });
  const list = () => sessionState().session?.notifications ?? [];

  return (
    <main class="h-full overflow-y-auto">
      <div class="mx-auto w-full max-w-[640px] p-5">
        <header class="mb-[18px] flex items-center gap-3.5">
          <button
            type="button"
            class="rounded-xl border border-line bg-white px-4 py-2.5 text-[17px] font-bold text-primary"
            onClick={() => setScreen({ name: 'home' })}
          >
            ‹ Back
          </button>
          <h1 class="text-[26px] font-extrabold">Messages</h1>
        </header>
        <Show when={list().length} fallback={<p class="mt-10 text-center text-[17px] text-muted">No messages from your family right now.</p>}>
          <For each={list()}>
            {(notice) => (
              <div class={`mb-2.5 flex items-center gap-3.5 rounded-xl bg-white p-4 ${wasNew.has(notice.id) ? 'border-2 border-primary' : 'border border-line'}`}>
                <PhoneIncoming size={28} class="shrink-0 text-primary" />
                <div class="flex-1">
                  <p class="text-lg font-bold">{noticeText(notice)}</p>
                  <p class="mt-1 text-sm text-muted">{ago(notice.created_at, Date.now())}</p>
                </div>
                <Show when={wasNew.has(notice.id)}>
                  <span class="rounded-full bg-primary px-2.5 py-1 text-[13px] font-extrabold text-white">New</span>
                </Show>
              </div>
            )}
          </For>
        </Show>
        <p class="mt-5 text-center text-[13px] text-muted">Messages are removed after 7 days.</p>
      </div>
    </main>
  );
}
