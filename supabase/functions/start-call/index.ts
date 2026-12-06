// start-call: a kiosk asks to call one contact.
// 1. The database function kiosk_start_call checks everything AS THE KIOSK
//    (registered kiosk, open session, contact exists, enough tokens) and
//    creates the call.
// 2. We give the kiosk a pass (token) for the call's LiveKit room.
import { adminClient, callerClient, cors, dbErrorMessage, joinToken, json, LIVEKIT_URL } from '../_shared/livekit.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  try {
    if (!req.headers.get('Authorization')) return json({ error: 'Not signed in' }, 401);
    const { session_id, slot, call_type } = await req.json();
    if (call_type !== 'audio' && call_type !== 'video') return json({ error: 'Unknown call type' }, 400);
    if (![1, 2, 3, 4, 5].includes(Number(slot))) return json({ error: 'Unknown contact' }, 400);

    const db = callerClient(req);
    const { data: call, error } = await db.rpc('kiosk_start_call', {
      p_session_id: session_id,
      p_slot: slot,
      p_call_type: call_type,
    });
    if (error) return json({ error: dbErrorMessage(error, 'kiosk_start_call') }, 400);

    // The student's real name, so the family sees it under the video (not "Student").
    const { data: who } = await adminClient()
      .from('calls')
      .select('students(full_name)')
      .eq('id', call.call_id)
      .single();
    const studentName = (who?.students as { full_name?: string } | null)?.full_name || 'Student';
    const token = await joinToken(call.room, 'kiosk', studentName);

    return json({ ...call, livekit_url: LIVEKIT_URL, token });
  } catch (e) {
    console.error('start-call failed', e);
    return json({ error: 'Could not start the call. Please try again.' }, 500);
  }
});
