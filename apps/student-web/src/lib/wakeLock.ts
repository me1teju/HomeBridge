// Keep the kiosk's screen on. The browser drops the lock when the page is
// hidden, so it is asked for again when it comes back.
export function keepScreenOn() {
  const ask = () => {
    if (document.visibilityState === 'visible') navigator.wakeLock?.request('screen').catch(() => {});
  };
  ask();
  document.addEventListener('visibilitychange', ask);
  document.addEventListener('pointerdown', ask, { once: true });
}
