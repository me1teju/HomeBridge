// A new version of this page is switched to only while the kiosk is free.
import { registerSW } from 'virtual:pwa-register';

const CHECK_MS = 30 * 60 * 1000;
let waiting = false;

const apply = registerSW({
  onNeedRefresh: () => (waiting = true),
  onRegisteredSW: (_url, registration) => {
    setInterval(() => void registration?.update().catch(() => {}), CHECK_MS);
  },
});

export function updateIfFree(free: boolean) {
  if (free && waiting) {
    waiting = false;
    void apply(true);
  }
}
