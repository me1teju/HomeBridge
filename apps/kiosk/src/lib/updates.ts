// Browser version (the phone version is updates.native.ts). On the Pi (scripts/pi/build-web.sh
// sets the build's ID) the page looks at version.json next to it, and reloads into a newer
// build only while the kiosk is free.
import { useEffect } from 'react';

const BUILD_ID = process.env.EXPO_PUBLIC_BUILD_ID;
const CHECK_MS = 30 * 60 * 1000;

export function useAutoUpdate(free: boolean) {
  useEffect(() => {
    if (!BUILD_ID || !free) return;
    let stopped = false;
    async function check() {
      try {
        const res = await fetch('/version.json', { cache: 'no-store' });
        const { build } = await res.json();
        if (!stopped && build && build !== BUILD_ID) window.location.reload();
      } catch {
        // No answer: try again later.
      }
    }
    check();
    const t = setInterval(check, CHECK_MS);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [free]);
}
