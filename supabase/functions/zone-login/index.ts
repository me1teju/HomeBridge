// zone-login: the admin app logs in with ZONE ID + 6-digit PIN (no email).
// 1. The database (zone_login_check) checks the PIN, counts wrong tries and
//    locks the zone for 15 minutes after 5 wrong PINs.
// 2. Each zone has a hidden Supabase login (an email nobody types). We make a
//    one-time login code for it here on the server and swap it for a session,
//    which we hand to the app. Apps never see the hidden email.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { adminClient, cors, json } from '../_shared/livekit.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  try {
    const { zone_id, pin } = await req.json();
    if (!zone_id || !pin) return json({ error: 'Enter your Campus ID and PIN.' }, 400);

    const admin = adminClient();
    const { data: check, error } = await admin.rpc('zone_login_check', {
      p_login_id: String(zone_id),
      p_pin: String(pin),
    });
    if (error) throw error;
    if (!check?.ok) return json({ error: check?.error ?? 'Could not log in.' }, 401);

    const { data: u, error: userError } = await admin.auth.admin.getUserById(check.user_id);
    if (userError || !u.user?.email) throw userError ?? new Error('Zone login has no email');

    const { data: link, error: linkError } = await admin.auth.admin.generateLink({
      type: 'magiclink',
      email: u.user.email,
    });
    if (linkError) throw linkError;

    const apikey =
      req.headers.get('apikey') ??
      Deno.env.get('SUPABASE_ANON_KEY') ??
      (JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ?? '{}') as Record<string, string>).default;
    const auth = createClient(Deno.env.get('SUPABASE_URL')!, apikey!, { auth: { persistSession: false } });
    const { data: s, error: otpError } = await auth.auth.verifyOtp({
      type: 'magiclink',
      token_hash: link.properties.hashed_token,
    });
    if (otpError || !s.session) throw otpError ?? new Error('No session');

    return json({ access_token: s.session.access_token, refresh_token: s.session.refresh_token });
  } catch (e) {
    console.error('zone-login failed', e);
    return json({ error: 'Could not log in. Please try again.' }, 500);
  }
});
