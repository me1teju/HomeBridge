// The Raspberry Pi setup script opens the page once with #pair=12345678, so
// nobody has to type the code. Everything after "#" stays in the browser: it is
// never sent to the server or written to its logs.
type Kiosk = {
  refresh(): Promise<void>;
  state(): { status: { state: string } };
  pair(code: string): Promise<string | null>;
};

export function takePairCode(hash: string): string | null {
  return /^#pair=(\d{8})$/.exec(hash)?.[1] ?? null;
}

/** null = nothing to do, or registered; otherwise what to show. */
export async function pairFromLink(hash: string, kiosk: Kiosk): Promise<string | null> {
  const code = takePairCode(hash);
  if (!code) return null;
  await kiosk.refresh();
  return kiosk.state().status.state === 'unpaired' ? kiosk.pair(code) : null;
}
