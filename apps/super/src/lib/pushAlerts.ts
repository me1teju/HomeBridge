// Browser version of pushAlerts.native.ts: no push in the browser, so these do nothing.
export async function startPushAlerts(): Promise<() => void> {
  return () => {};
}

export async function forgetThisPhone() {}

export function onAlertOpened(_open: () => void): () => void {
  return () => {};
}
