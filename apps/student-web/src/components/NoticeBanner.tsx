// A banner over any screen, also during a call, when a parent presses "Call me".
import BellRing from 'lucide-solid/icons/bell-ring';
import { createEffect, createMemo, onCleanup, Show } from 'solid-js';
import { session, sessionState } from '../lib/app.ts';

export default function NoticeBanner() {
  // The session changes every second; the 10 seconds must start only for a new message.
  const current = createMemo(() => sessionState().alert);
  createEffect(() => {
    if (!current()) return;
    const timer = setTimeout(() => session.dismissAlert(), 10_000);
    onCleanup(() => clearTimeout(timer));
  });

  return (
    <Show when={sessionState().alert}>
      {(alert) => (
        <button
          type="button"
          role="alert"
          class="fixed inset-x-3 top-3 z-50 flex items-center gap-3.5 rounded-xl bg-primary px-[18px] py-3.5 text-left text-white shadow-lg"
          onClick={() => session.dismissAlert()}
        >
          <BellRing size={34} class="shrink-0" />
          <span>
            <span class="block text-xl font-extrabold">{alert().contact_name || 'Your family'} asked you to call</span>
            <span class="block text-sm opacity-85">Tap to close</span>
          </span>
        </button>
      )}
    </Show>
  );
}
