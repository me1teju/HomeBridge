// parent-login: log a parent in with PHONE NUMBER + password.
// Supabase logins work by email, so we look up the email that belongs to the
// phone number here on the server (apps never see anyone's email), then log in
// with it and hand the app its session.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import { adminClient, clientIp, cors, json } from '../_shared/livekit.ts';

// Rate limits (security audit 2026-12-05), counted in the database (login_attempts):
// per network: 60 tries in 15 minutes (many phones on mobile data share one address);
// per phone number from one network: 10 FAILED tries in 15 minutes (stops password guessing);
// per phone number from all networks together: 50 FAILED tries in 15 minutes.
// (Second audit, 2026-12-06: the old "10 per phone number from anywhere" let a stranger
// lock a parent out with 10 wrong passwords; now that needs 5 different networks.)
const WINDOW = '15 minutes';
const MAX_PER_IP = 60;
const MAX_FAILED_PER_PHONE_IP = 10;
const MAX_FAILED_PER_PHONE = 50;
const TOO_MANY = 'Too many tries. Please wait 15 minutes and try again.';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  try {
    const { phone, password } = await req.json();
    if (!phone || !password) return json({ error: 'Enter your phone number and password.' }, 400);

    const admin = adminClient();
    const ipKey = `parent-ip:${clientIp(req)}`;
    const digits = String(phone).replace(/\D/g, '').slice(-10);
    const phoneKey = `parent-phone:${digits}`;
    const phoneIpKey = `parent-phone-ip:${digits}:${clientIp(req)}`;
    // Check all three limits and write this try down in ONE database step, before the password
    // is checked (security audit run 2, 2026-12-16): tries sent at the same moment used to all
    // pass the check. The try is written as failed; it's marked OK below if the login works.
    const { data: tryIds, error: takeError } = await admin.rpc('throttle_take', {
      p_keys: [ipKey, phoneIpKey, phoneKey],
      p_maxes: [MAX_PER_IP, MAX_FAILED_PER_PHONE_IP, MAX_FAILED_PER_PHONE],
      p_failures_only: [false, true, true],
      p_window: WINDOW,
    });
    if (takeError) throw takeError;
    if (!Array.isArray(tryIds)) return json({ error: TOO_MANY }, 429);
    const note = async (ok: boolean) => {
      if (ok) await admin.rpc('throttle_mark_ok', { p_ids: tryIds });
    };

    const { data: email, error } = await admin.rpc('parent_login_email', { p_phone: String(phone) });
    if (error) throw error;
    if (!email) {
      await note(false);
      return json({ error: 'No account found with this phone number.', code: 'no_account' }, 404);
    }

    const apikey =
      req.headers.get('apikey') ??
      Deno.env.get('SUPABASE_ANON_KEY') ??
      (JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ?? '{}') as Record<string, string>).default;
    const auth = createClient(Deno.env.get('SUPABASE_URL')!, apikey!, { auth: { persistSession: false } });
    const { data, error: loginError } = await auth.auth.signInWithPassword({ email, password: String(password) });

    await note(!loginError && !!data.session);
    if (loginError || !data.session) {
      if (loginError?.code === 'invalid_credentials') return json({ error: 'Wrong password entered.' }, 401);
      if (loginError?.code === 'email_not_confirmed')
        return json({ error: 'Please confirm your email first (check your inbox for the code).' }, 401);
      // Anything else (e.g. Supabase's own rate limit): logged here, a plain message for the app.
      console.warn('parent-login refused', loginError?.code, loginError?.message);
      return json({ error: 'Could not log in. Please try again.' }, 401);
    }

    return json({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    });
  } catch (e) {
    console.error('parent-login failed', e);
    return json({ error: 'Could not log in. Please try again.' }, 500);
  }
});
