// delete-account: a parent deletes their own HomeBridge account from the app
// (2026-11-20; Apple and Google require this for apps where people sign up).
// The parent types their password again, so someone holding an unlocked phone
// can't do it by accident. Deleting the login also deletes, through the
// database's own links: the parents row (name, phone, email, push addresses),
// their notifications and test calls. Call history stays with the STUDENT
// (call_participants keeps the phone number; parent_id becomes empty), and the
// student's contact list is the college's, so it doesn't change. Signing up
// again with the same phone links the parent to the student again.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import { adminClient, callerClient, cors, json } from '../_shared/livekit.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  try {
    // Who is asking: their own login (not anything they send).
    const { data: me } = await callerClient(req).auth.getUser();
    const user = me?.user;
    if (!user?.email) return json({ error: 'Please log in again, then try again.' }, 401);

    const { password } = await req.json().catch(() => ({}));
    if (!password) return json({ error: 'Enter your password.' }, 400);

    // Staff logins can't be deleted here (zones and super users are managed in the Super app).
    const admin = adminClient();
    const { data: staff } = await admin.from('staff').select('id').eq('id', user.id).maybeSingle();
    if (staff) return json({ error: 'Staff accounts can\'t be deleted here.' }, 403);

    // Check the password (a throwaway login that is never saved).
    const apikey =
      req.headers.get('apikey') ??
      Deno.env.get('SUPABASE_ANON_KEY') ??
      (JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ?? '{}') as Record<string, string>).default;
    const check = createClient(Deno.env.get('SUPABASE_URL')!, apikey!, { auth: { persistSession: false } });
    const { error: pwError } = await check.auth.signInWithPassword({ email: user.email, password: String(password) });
    if (pwError) {
      if (pwError.code === 'invalid_credentials') return json({ error: 'Wrong password entered.' }, 401);
      return json({ error: 'Could not check your password. Please try again.' }, 401);
    }

    // Not while a call is ringing for them or running with them in it.
    const { data: busy } = await admin
      .from('call_participants')
      .select('id, calls!inner(status)')
      .eq('parent_id', user.id)
      .in('outcome', ['ringing', 'joined'])
      .in('calls.status', ['ringing', 'connected'])
      .limit(1);
    if (busy && busy.length > 0)
      return json({ error: 'You are in a call right now. Please end the call first, then try again.' }, 409);

    const { error: delError } = await admin.auth.admin.deleteUser(user.id);
    if (delError) throw delError;
    console.log('account deleted', user.id);
    return json({ ok: true });
  } catch (e) {
    console.error('delete-account failed', e);
    return json({ error: 'Could not delete your account. Please try again.' }, 500);
  }
});
