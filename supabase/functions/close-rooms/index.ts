// close-rooms: shut the LiveKit rooms of calls the database has already ended
// (no balance, missed, logged out...). Called by the 5-second billing job.
// Safe to call by anyone: it only closes rooms of calls that are ALREADY over.
import { adminClient, deleteRoom, json } from '../_shared/livekit.ts';

Deno.serve(async () => {
  const db = adminClient();
  const { data, error } = await db.rpc('rooms_to_close');
  if (error) {
    console.error('rooms_to_close failed', error);
    return json({ error: 'failed' }, 500);
  }

  let closed = 0;
  for (const row of (data ?? []) as { call_id: string; room: string }[]) {
    try {
      await deleteRoom(row.room);
      await db.rpc('mark_room_closed', { p_call_id: row.call_id });
      closed++;
    } catch (e) {
      console.error('could not close room', row.room, e); // tried again by the next job run
    }
  }
  return json({ ok: true, closed });
});
