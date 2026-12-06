// create-zone: a super user adds a zone (Zone ID + name + 6-digit PIN).
// Making a Supabase login needs the server's admin key, so it happens here:
// 1. check the caller is a super user,
// 2. make the zone's hidden login (random email + random password nobody knows;
//    zones log in through zone-login with their PIN),
// 3. save the zone with super_create_zone AS THE CALLER (the database checks
//    everything again). If that fails, the hidden login is deleted again.
import { adminClient, callerClient, cors, dbErrorMessage, json } from '../_shared/livekit.ts';

function randomSecret() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  try {
    if (!req.headers.get('Authorization')) return json({ error: 'Not signed in' }, 401);
    const { login_id, name, pin } = await req.json();

    const caller = callerClient(req);
    const { data: isSuper } = await caller.rpc('is_super_user');
    if (isSuper !== true) return json({ error: 'Only super users can manage campuses' }, 403);
    if (!/^[0-9]{6}$/.test(String(pin ?? ''))) return json({ error: 'The PIN must be exactly 6 numbers' }, 400);

    const admin = adminClient();
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email: `zone-${crypto.randomUUID()}@zones.homebridge.invalid`,
      password: randomSecret(),
      email_confirm: true,
      user_metadata: { kind: 'zone' },
    });
    if (createError || !created.user) throw createError ?? new Error('No user');

    const { error: dbError } = await caller.rpc('super_create_zone', {
      p_user_id: created.user.id,
      p_login_id: String(login_id ?? ''),
      p_name: String(name ?? ''),
      p_pin: String(pin),
    });
    if (dbError) {
      await admin.auth.admin.deleteUser(created.user.id);
      return json({ error: dbErrorMessage(dbError, 'super_create_zone') }, 400);
    }
    return json({ id: created.user.id });
  } catch (e) {
    console.error('create-zone failed', e);
    return json({ error: 'Could not create the campus. Please try again.' }, 500);
  }
});
