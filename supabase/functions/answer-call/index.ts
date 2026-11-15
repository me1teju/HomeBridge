// answer-call: a parent answers an incoming call.
// The database (parent_answer_call, run AS THE PARENT) checks this parent was
// invited and the call is still on. Then we give them a LiveKit pass.
// Billing starts when they actually join the room (LiveKit webhook).
import { callerClient, cors, joinToken, json, LIVEKIT_URL } from '../_shared/livekit.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  try {
    if (!req.headers.get('Authorization')) return json({ error: 'Not signed in' }, 401);
    const { call_id } = await req.json();

    const { data, error } = await callerClient(req).rpc('parent_answer_call', { p_call_id: call_id });
    if (error) return json({ error: error.message }, 400);

    const token = await joinToken(data.room, `parent-${data.slot}`, 'Parent');
    return json({ ...data, call_id, livekit_url: LIVEKIT_URL, token });
  } catch (e) {
    console.error('answer-call failed', e);
    return json({ error: 'Could not join the call. Please try again.' }, 500);
  }
});
