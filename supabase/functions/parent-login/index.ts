// parent-login: log a parent in with PHONE NUMBER + password.
// Supabase logins work by email, so we look up the email that belongs to the
// phone number here on the server (apps never see anyone's email), then log in
// with it and hand the app its session.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { adminClient, cors, json } from '../_shared/livekit.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  try {
    const { phone, password } = await req.json();
    if (!phone || !password) return json({ error: 'Enter your phone number and password.' }, 400);

    const { data: email, error } = await adminClient().rpc('parent_login_email', { p_phone: String(phone) });
    if (error) throw error;
    if (!email) return json({ error: 'No account found with this phone number.', code: 'no_account' }, 404);

    const apikey =
      req.headers.get('apikey') ??
      Deno.env.get('SUPABASE_ANON_KEY') ??
      (JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ?? '{}') as Record<string, string>).default;
    const auth = createClient(Deno.env.get('SUPABASE_URL')!, apikey!, { auth: { persistSession: false } });
    const { data, error: loginError } = await auth.auth.signInWithPassword({ email, password: String(password) });

    if (loginError || !data.session) {
      if (loginError?.code === 'invalid_credentials') return json({ error: 'Wrong password entered.' }, 401);
      if (loginError?.code === 'email_not_confirmed')
        return json({ error: 'Please confirm your email first (check your inbox for the code).' }, 401);
      return json({ error: loginError?.message ?? 'Could not log in. Please try again.' }, 401);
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
