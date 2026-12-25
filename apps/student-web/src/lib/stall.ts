// LiveKit's own "connection lost" report came too late or not at all on the
// Android kiosk (about 40 s of silence), so the sound packets arriving from each
// family member are watched too. Phones keep sending small ones even in silence.
const LOST_AFTER_MS = 6000;

/** `packets`: how many have arrived so far; null = muted, or nothing to watch. */
export type Heard = { id: string; name: string; packets: number | null };

export function createStallWatch(now: () => number) {
  const seen = new Map<string, { packets: number; at: number }>();
  return (people: Heard[]): string[] => {
    const lost: string[] = [];
    for (const { id, name, packets } of people) {
      if (packets === null) {
        seen.delete(id);
        continue;
      }
      const before = seen.get(id);
      if (!before || packets > before.packets) seen.set(id, { packets, at: now() });
      else if (now() - before.at >= LOST_AFTER_MS) lost.push(name);
    }
    return lost;
  };
}
