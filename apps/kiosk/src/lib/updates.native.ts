// Over-the-air updates (EAS Update) for the kiosk.
// A normal app picks up a new update when it is opened again, but a kiosk
// runs for days without restarting. So the kiosk checks every 30 minutes
// by itself, downloads a new update in the background, and switches to it
// only when the kiosk is free (nobody logged in, not unlocked by an operator)
// and has stayed free for a minute. The restart takes a couple of seconds
// and the app comes back locked, at the student login screen.
// Test builds (loading code from the laptop) have updates switched off: this does nothing there.
import * as Updates from 'expo-updates';
import { useEffect, useRef, useState } from 'react';

const CHECK_EVERY_MS = 30 * 60 * 1000;
const FREE_FOR_MS = 60 * 1000;

export function useAutoUpdate(free: boolean) {
  const [downloaded, setDownloaded] = useState(false);
  const busy = useRef(false);

  // Look for a new update now and every 30 minutes.
  useEffect(() => {
    if (!Updates.isEnabled) return;
    async function check() {
      if (busy.current) return;
      busy.current = true;
      try {
        const found = await Updates.checkForUpdateAsync();
        if (found.isAvailable) {
          const got = await Updates.fetchUpdateAsync();
          if (got.isNew) setDownloaded(true);
        }
      } catch {
        // No internet or the update server is down: try again next time.
      } finally {
        busy.current = false;
      }
    }
    check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, []);

  // A new update is waiting: switch to it once the kiosk has been free for a minute.
  useEffect(() => {
    if (!downloaded || !free) return;
    const timer = setTimeout(() => {
      Updates.reloadAsync().catch(() => {});
    }, FREE_FOR_MS);
    return () => clearTimeout(timer);
  }, [downloaded, free]);
}
