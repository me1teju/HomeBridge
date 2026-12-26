/** A new version of the page is switched to only after the kiosk was left alone this long. */
const FREE_FOR_MS = 60_000;

export function createFreeWait(now: () => number) {
  let since: number | null = null;
  return {
    /** Someone touched the screen or typed. */
    used: () => void (since = now()),
    /** `free`: nobody logged in and no operator at work. */
    ready(free: boolean): boolean {
      if (!free) since = null;
      else since ??= now();
      return since !== null && now() - since >= FREE_FOR_MS;
    },
  };
}
