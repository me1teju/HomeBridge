// zone-login: the admin app logs in with ZONE ID + 6-digit PIN (no email).
// 1. The database (zone_login_check) checks the PIN, counts wrong tries and
//    locks the zone for 15 minutes after 5 wrong PINs.
// 2. Each zone has a hidden Supabase login (an email nobody types). We make a
//    one-time login code for it here on the server and swap it for a session,
//    which we hand to the app. Apps never see the hidden email.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import { adminClient, clientIp, cors, json } from '../_shared/livekit.ts';

// Rate limits (security audit 2026-12-05), on top of each campus's own lock after 5 wrong PINs:
// per network: 20 tries in 15 minutes;
// all campuses together: 60 FAILED tries in 15 minutes, so nobody can try one PIN on
// every campus at once (the per-campus lock alone allowed that).
const WINDOW = '15 minutes';
const MAX_PER_IP = 20;
const MAX_FAILED_ALL = 60;
// While the all-campuses limit is full, a network with fewer than 3 wrong tries still gets in
// (a typo or two), so someone sending wrong logins can't lock every campus out.
const MAX_FAILED_IP_WHEN_BUSY = 3;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  try {
    const { zone_id, pin } = await req.json();
    if (!zone_id || !pin) return json({ error: 'Enter your Campus ID and PIN.' }, 400);

    const admin = adminClient();
    const ipKey = `zone-ip:${clientIp(req)}`;
    const allKey = 'zone-all';
    const [{ data: ipOk }, { data: allOk }, { data: ipClean }] = await Promise.all([
      admin.rpc('throttle_ok', { p_key: ipKey, p_max: MAX_PER_IP, p_window: WINDOW }),
      admin.rpc('throttle_ok', { p_key: allKey, p_max: MAX_FAILED_ALL, p_window: WINDOW, p_failures_only: true }),
      admin.rpc('throttle_ok', { p_key: ipKey, p_max: MAX_FAILED_IP_WHEN_BUSY, p_window: WINDOW, p_failures_only: true }),
    ]);
    if (ipOk !== true) return json({ error: 'Too many tries. Please wait 15 minutes and try again.' }, 429);
    // The all-campuses limit only stops networks that made wrong tries themselves (security audit
    // run 2, 2026-12-16): before, a few networks sending wrong logins locked out every campus.
    if (allOk !== true && ipClean !== true)
      return json({ error: 'Too many wrong Campus logins right now. Please wait 15 minutes and try again.' }, 429);

    const { data: check, error } = await admin.rpc('zone_login_check', {
      p_login_id: String(zone_id),
      p_pin: String(pin),
    });
    if (error) throw error;
    await Promise.all([
      admin.rpc('throttle_note', { p_key: ipKey, p_ok: !!check?.ok }),
      admin.rpc('throttle_note', { p_key: allKey, p_ok: !!check?.ok }),
    ]);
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
