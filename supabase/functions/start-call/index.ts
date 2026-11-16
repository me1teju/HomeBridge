// start-call: a kiosk asks to call one contact.
// 1. The database function kiosk_start_call checks everything AS THE KIOSK
//    (registered kiosk, open session, contact exists, enough tokens) and
//    creates the call.
// 2. We give the kiosk a pass (token) for the call's LiveKit room.
// 3. While testing (secret CALL_TEST_LINKS=on) we also return a browser link
//    for the parent to join. The parent app replaces this in Phase 6.
import { adminClient, callerClient, cors, joinToken, json, LIVEKIT_URL } from '../_shared/livekit.ts';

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
    if (error) return json({ error: error.message }, 400);

    // The student's real name, so the family sees it under the video (not "Student").
    const { data: who } = await adminClient()
      .from('calls')
      .select('students(full_name)')
      .eq('id', call.call_id)
      .single();
    const studentName = (who?.students as { full_name?: string } | null)?.full_name || 'Student';
    const token = await joinToken(call.room, 'kiosk', studentName);

    let test_join_url: string | null = null;
    if (Deno.env.get('CALL_TEST_LINKS') === 'on') {
      const parentToken = await joinToken(call.room, `parent-${call.slot}`, call.contact_name, 1);
      test_join_url =
        `https://meet.livekit.io/custom?liveKitUrl=${encodeURIComponent(LIVEKIT_URL)}` +
        `&token=${encodeURIComponent(parentToken)}`;
    }

    return json({ ...call, livekit_url: LIVEKIT_URL, token, test_join_url });
  } catch (e) {
    console.error('start-call failed', e);
    return json({ error: 'Could not start the call. Please try again.' }, 500);
  }
});
