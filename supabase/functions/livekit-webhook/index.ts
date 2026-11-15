// livekit-webhook: LiveKit Cloud tells us who joined or left a call room.
// Every message is signed by LiveKit; unsigned or forged messages are refused.
//   parent joins  → billing starts (minute 1 charged at once)
//   parent leaves → call ends when no parent is left
//   kiosk leaves  → call ends
//   room finished → call ends
// Anyone joining a call that is already over is thrown out (room deleted).
import { WebhookReceiver } from 'npm:livekit-server-sdk@2';
import { adminClient, API_KEY, API_SECRET, deleteRoom, json } from '../_shared/livekit.ts';

const receiver = new WebhookReceiver(API_KEY, API_SECRET);

// "parent-2" → 2, "kiosk" → null
function slotOf(identity: string | undefined): number | null {
  const m = /^parent-([1-3])$/.exec(identity ?? '');
  return m ? Number(m[1]) : null;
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
  const slot = slotOf(identity);

  try {
    switch (event.event) {
      case 'participant_joined': {
        if (slot !== null) {
          const { error } = await db.rpc('call_parent_joined', { p_room: room, p_slot: slot });
          if (error) throw error;
        }
        const { data: open } = await db.rpc('call_is_open', { p_room: room });
        if (open === false) await deleteRoom(room);
        break;
      }
      case 'participant_left':
      case 'participant_connection_aborted': {
        if (slot === null && identity !== 'kiosk') break;
        const { error } = await db.rpc('call_participant_left', { p_room: room, p_slot: slot });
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
