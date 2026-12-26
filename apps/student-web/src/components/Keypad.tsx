import Delete from 'lucide-solid/icons/delete';
import { For } from 'solid-js';
import { KEY_ROWS } from '../lib/keypad.ts';

export default function Keypad(props: { onKey: (key: string) => void; disabled?: boolean }) {
  const key = 'flex h-14 min-w-0 flex-1 items-center justify-center rounded-lg border border-line bg-white text-xl font-extrabold disabled:opacity-50';
  return (
    // Buttons, not key presses: the card reader's typing can't be confused with them.
    <div class="mt-4 flex flex-col gap-1.5" role="group" aria-label="On-screen keys">
      <For each={KEY_ROWS}>
        {(row, i) => (
          <div class="flex justify-center gap-1.5">
            <For each={[...row]}>
              {(letter) => (
                <button type="button" class={key} disabled={props.disabled} onClick={() => props.onKey(letter)}>
                  {letter}
                </button>
              )}
            </For>
            {i() === KEY_ROWS.length - 1 && (
              <button
                type="button"
                class={`${key} flex-[2] text-danger`}
                aria-label="Delete the last character"
                disabled={props.disabled}
                onClick={() => props.onKey('back')}
              >
                <Delete size={26} />
              </button>
            )}
          </div>
        )}
      </For>
    </div>
  );
}
