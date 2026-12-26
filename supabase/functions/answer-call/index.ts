// answer-call: a parent answers an incoming call.
// The database (parent_answer_call, run AS THE PARENT) checks this parent was
// invited and the call is still on. While it's still ringing we also check that the
// kiosk is in the room. Then we give them a LiveKit pass.
// Billing starts when they actually join the room (LiveKit webhook).
import { adminClient, callerClient, cors, dbErrorMessage, joinToken, json, kioskInRoom, LIVEKIT_URL } from '../_shared/livekit.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  try {
    if (!req.headers.get('Authorization')) return json({ error: 'Not signed in' }, 401);
    const { call_id } = await req.json();

    const { data, error } = await callerClient(req).rpc('parent_answer_call', { p_call_id: call_id });
    if (error) return json({ error: dbErrorMessage(error, 'parent_answer_call') }, 400);

    // This parent's name as the student saved it (e.g. "Amma"), shown under their video.
    const db = adminClient();
    const { data: call } = await db.from('calls').select('student_id, status').eq('id', call_id).single();
    // Joining is what starts the student's billing, so a call that is still ringing needs
    // someone at the other end. The kiosk isn't there if it never got the call (the reply
    // was lost, the student pressed Back while it was starting, or the app closed).
    if (call?.status === 'ringing' && !(await kioskInRoom(data.room))) {
      return json({ error: "The student's kiosk isn't connected. Please wait for them to call again." }, 409);
    }
    const { data: contact } = call
      ? await db
          .from('student_contacts')
          .select('contact_name')
          .eq('student_id', call.student_id)
          .eq('slot', data.slot)
          .maybeSingle()
      : { data: null };
    // The pass names the ring being answered ("parent-2-1234") and lasts 15 minutes (security
    // audit run 2, 2026-12-16): a pass from an earlier ring isn't let in by the webhook, and an old
    // pass can't be used for long. LiveKit gives connected phones fresh passes by itself.
    const { data: ring, error: ringError } = await db.rpc('call_parent_ring', { p_room: data.room, p_slot: data.slot });
    if (ringError) throw ringError;
    const identity = ring ? `parent-${data.slot}-${ring}` : `parent-${data.slot}`;
    const token = await joinToken(data.room, identity, contact?.contact_name || 'Parent', 0.25, true);
    return json({ ...data, call_id, livekit_url: LIVEKIT_URL, token });
  } catch (e) {
    console.error('answer-call failed', e);
    return json({ error: 'Could not join the call. Please try again.' }, 500);
  }
});
