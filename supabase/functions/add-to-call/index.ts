// add-to-call: the kiosk adds one of the student's contacts to a running call
// (conference). Only kiosks can do this, and only for the student's own
// contacts: the database function kiosk_add_to_call checks it AS THE KIOSK.
// The added parent's phone rings through the usual push. Billing is unchanged.
import { callerClient, cors, dbErrorMessage, json } from '../_shared/livekit.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  try {
    if (!req.headers.get('Authorization')) return json({ error: 'Not signed in' }, 401);
    const { call_id, slot } = await req.json();
    if (![1, 2, 3, 4, 5].includes(Number(slot))) return json({ error: 'Unknown contact' }, 400);

    const db = callerClient(req);
    const { data: added, error } = await db.rpc('kiosk_add_to_call', { p_call_id: call_id, p_slot: slot });
    if (error) return json({ error: dbErrorMessage(error, 'kiosk_add_to_call') }, 400);

    return json(added);
  } catch (e) {
    console.error('add-to-call failed', e);
    return json({ error: 'Could not add this person. Please try again.' }, 500);
  }
});
