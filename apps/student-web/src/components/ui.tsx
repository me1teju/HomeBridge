// Small building blocks shared by every screen.
import type { JSX, ParentProps } from 'solid-js';
import { Show } from 'solid-js';
import { maintenance, setMaintenance } from '../lib/app.ts';

export function Button(props: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  secondary?: boolean;
  class?: string;
}) {
  return (
    <button
      type="button"
      onClick={() => props.onClick()}
      disabled={props.disabled || props.busy}
      class={`mt-5 w-full rounded-[10px] py-3.5 text-base font-bold disabled:opacity-50 ${
        props.secondary ? 'border border-line bg-white text-primary' : 'bg-primary text-white'
      } ${props.class ?? ''}`}
    >
      {props.busy ? (
        <span class="flex items-center justify-center gap-2">
          <span class="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
          Please wait…
        </span>
      ) : (
        props.title
      )}
    </button>
  );
}

export function Message(props: { text: string | null | undefined }) {
  return (
    <Show when={props.text}>
      <p role="alert" class="mt-3.5 rounded-lg bg-danger-bg p-2.5 text-sm text-danger">
        {props.text}
      </p>
    </Show>
  );
}

/** A centred page that scrolls when the on-screen keyboard takes half of it. */
export function Center(props: ParentProps) {
  return (
    <main class="h-full overflow-y-auto">
      <div class="flex min-h-full flex-col items-center justify-center gap-2 p-6 text-center">{props.children}</div>
    </main>
  );
}

export function Panel(props: ParentProps<{ class?: string }>) {
  return (
    <div class={`w-full max-w-[460px] rounded-xl border border-line bg-white p-7 text-left ${props.class ?? ''}`}>
      {props.children}
    </div>
  );
}

// 5 quick taps open the operator's PIN pad. No visible feedback on purpose.
let taps: number[] = [];
export function SecretTap(props: { children: JSX.Element }) {
  return (
    <div
      onClick={() => {
        taps = [...taps.filter((t) => Date.now() - t < 3000), Date.now()];
        if (taps.length >= 5 && maintenance() === 'closed') {
          taps = [];
          setMaintenance('pin');
        }
      }}
    >
      {props.children}
    </div>
  );
}
