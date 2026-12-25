// A new version of this page is switched to only while the kiosk is free.
import { registerSW } from 'virtual:pwa-register';
import { createFreeWait } from './freeWait.ts';

const CHECK_MS = 30 * 60 * 1000;

/** `isFree`: nobody logged in, no operator at work. */
export function watchForUpdates(isFree: () => boolean) {
  let waiting = false;
  const free = createFreeWait(Date.now);
  const apply = registerSW({
    onNeedRefresh: () => (waiting = true),
    onRegisteredSW: (_url, registration) => {
      setInterval(() => void registration?.update().catch(() => {}), CHECK_MS);
    },
  });
  window.addEventListener('keydown', free.used, true);
  window.addEventListener('pointerdown', free.used, true);
  setInterval(() => {
    if (free.ready(isFree()) && waiting) {
      waiting = false;
      void apply(true);
    }
  }, 5000);
}
