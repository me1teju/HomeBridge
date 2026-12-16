// livekit-webhook: LiveKit Cloud tells us who joined or left a call room.
// Every message is signed by LiveKit; unsigned or forged messages are refused.
//   parent joins  → billing starts (minute 1 charged at once)
//   parent leaves → noted; after a 15-second grace (no rejoin) they're out,
//                   and the call ends when no parent is left
//   kiosk leaves  → noted; the call ends after the same 15-second grace
//   (the grace and the endings are done by the database, bill_all_calls)
//   room finished → call ends
// Anyone joining a call that is already over is thrown out (room deleted).
import { WebhookReceiver } from 'npm:livekit-server-sdk@2.20.1';
import { adminClient, API_KEY, API_SECRET, deleteRoom, json, removeParticipant } from '../_shared/livekit.ts';

const receiver = new WebhookReceiver(API_KEY, API_SECRET);

// "parent-2-1234" → slot 2, ring 1234 (passes since 2026-12-16 name the ring they were given for);
// "parent-2" → slot 2, no ring (older passes); "kiosk" → null
function parentOf(identity: string | undefined): { slot: number; ring: number | null } | null {
  const m = /^parent-([1-5])(?:-(\d+))?$/.exec(identity ?? '');
  return m ? { slot: Number(m[1]), ring: m[2] ? Number(m[2]) : null } : null;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  let event;
  try {
    const body = await req.text(); // must be the raw text for the signature check
    event = await receiver.receive(body, req.headers.get('Authorization') ?? undefined);
  } catch (e) {
    console.warn('webhook refused', String(e));
    return json({ error: 'invalid signature' }, 401);
  }

  const room = event.room?.name ?? '';
  if (!room.startsWith('hb-')) return json({ ok: true, ignored: true }); // not one of our call rooms

  const db = adminClient();
  const identity = event.participant?.identity;
  const parent = parentOf(identity);
  const slot = parent?.slot ?? null;
  const ring = parent?.ring ?? null;
  // This connection's id: a late "left" of an old connection must not undo a newer join.
  const sid = event.participant?.sid || null;

  try {
    switch (event.event) {
      case 'participant_joined': {
        if (slot !== null) {
          const { error } = await db.rpc('call_parent_joined', { p_room: room, p_slot: slot, p_sid: sid, p_ring: ring });
          if (error) throw error;
          // Only someone who answered a ring may stay. A family member who declined, was
          // missed or hung up and came back with an old room pass is removed (2026-12-06),
          // and so is a pass from an earlier ring (2026-12-16).
          const { data: allowed, error: allowedError } = await db.rpc('call_parent_allowed', { p_room: room, p_slot: slot, p_ring: ring });
          if (allowedError) throw allowedError;
          if (allowed === false && identity) await removeParticipant(room, identity);
        } else if (identity === 'kiosk') {
          // The kiosk (re)joined: cancels a "kiosk left" still in its 15-second grace.
          const { error } = await db.rpc('call_kiosk_joined', { p_room: room, p_sid: sid });
          if (error) throw error;
        }
        const { data: open } = await db.rpc('call_is_open', { p_room: room });
        if (open === false) await deleteRoom(room);
        break;
      }
      case 'participant_left':
      case 'participant_connection_aborted': {
        if (slot === null && identity !== 'kiosk') break;
        const { error } = await db.rpc('call_participant_left', { p_room: room, p_slot: slot, p_sid: sid });
        if (error) throw error;
        break;
      }
      case 'room_finished': {
        const { error } = await db.rpc('call_room_finished', { p_room: room });
        if (error) throw error;
        break;
      }
    }
    return json({ ok: true });
  } catch (e) {
    console.error('webhook handling failed', event.event, room, e);
    return json({ error: 'failed' }, 500); // LiveKit will retry
  }
});
