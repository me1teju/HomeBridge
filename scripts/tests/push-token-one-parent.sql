-- A push address belongs to one parent at a time, and can be cleared at logout
-- (migration 20261206152823). Changes nothing: rolled back. Run from the repo root:
--   supabase db query --remote --yes -f scripts/tests/push-token-one-parent.sql
do $$
declare
  r  text := '';
  pA uuid := gen_random_uuid();
  pB uuid := gen_random_uuid();
begin
  insert into auth.users (id, email, aud, role) values
    (pA, 'zz-tok-a-' || pA || '@example.invalid', 'authenticated', 'authenticated'),
    (pB, 'zz-tok-b-' || pB || '@example.invalid', 'authenticated', 'authenticated');
  insert into public.parents (id, phone, email, full_name) values
    (pA, '+919000000401', 'zz-tok-a-' || pA || '@example.invalid', 'Token A'),
    (pB, '+919000000402', 'zz-tok-b-' || pB || '@example.invalid', 'Token B');

  perform set_config('role', 'authenticated', true);
  -- Parent A saves phone X's address.
  perform set_config('request.jwt.claims', json_build_object('sub', pA, 'role', 'authenticated')::text, true);
  perform public.parent_set_push_token('zz-fcm-phone-X');
  -- Parent B logs in on the same phone.
  perform set_config('request.jwt.claims', json_build_object('sub', pB, 'role', 'authenticated')::text, true);
  perform public.parent_set_push_token('zz-fcm-phone-X');
  reset role;
  r := r || format(E'\n%s  same phone, second parent logs in: only B keeps the address (A: %s)',
    case when (select push_token from public.parents where id = pA) is null
          and (select push_token from public.parents where id = pB) = 'zz-fcm-phone-X' then 'PASS' else 'FAIL' end,
    coalesce((select push_token from public.parents where id = pA), 'none'));

  -- A test call from A on the same phone takes it back.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', pA, 'role', 'authenticated')::text, true);
  perform public.parent_start_test_call('zz-fcm-phone-X');
  reset role;
  r := r || format(E'\n%s  test call: the address moves to the parent who started it',
    case when (select push_token from public.parents where id = pB) is null
          and (select push_token from public.parents where id = pA) = 'zz-fcm-phone-X' then 'PASS' else 'FAIL' end);

  -- Logout: the app clears its address.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', pA, 'role', 'authenticated')::text, true);
  perform public.parent_set_push_token(null);
  reset role;
  r := r || format(E'\n%s  logout clears the address',
    case when (select push_token from public.parents where id = pA) is null then 'PASS' else 'FAIL' end);

  -- Logout on an OLD phone after logging in on a new one: the new phone's address stays
  -- (parent_clear_push_token only clears the address if it is still this phone's).
  update public.parents set push_token = 'zz-fcm-phone-NEW' where id = pA;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', pA, 'role', 'authenticated')::text, true);
  perform public.parent_clear_push_token('zz-fcm-phone-OLD');
  reset role;
  r := r || format(E'\n%s  logout on an old phone keeps the new phone''s address',
    case when (select push_token from public.parents where id = pA) = 'zz-fcm-phone-NEW' then 'PASS' else 'FAIL' end);
  perform set_config('role', 'authenticated', true);
  perform public.parent_clear_push_token('zz-fcm-phone-NEW');
  reset role;
  r := r || format(E'\n%s  logout on the current phone clears its address',
    case when (select push_token from public.parents where id = pA) is null then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  parent_clear_push_token: apps may call it, anon may not',
    case when has_function_privilege('authenticated', 'public.parent_clear_push_token(text)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.parent_clear_push_token(text)', 'EXECUTE') then 'PASS' else 'FAIL' end);

  -- Other parents with other phones are untouched.
  update public.parents set push_token = 'zz-fcm-phone-Y' where id = pB;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', pA, 'role', 'authenticated')::text, true);
  perform public.parent_set_push_token('zz-fcm-phone-X');
  reset role;
  r := r || format(E'\n%s  a different phone''s address is not touched',
    case when (select push_token from public.parents where id = pB) = 'zz-fcm-phone-Y' then 'PASS' else 'FAIL' end);

  -- iPhone (2026-12-15): A used the iPhone (Firebase Z, VoIP V), then B logs in on it.
  -- A must lose the Firebase address too, or A's calls ring on B's login.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', pA, 'role', 'authenticated')::text, true);
  perform public.parent_set_voip_token('zz-voip-V', 'zz-fcm-iphone-Z');
  perform set_config('request.jwt.claims', json_build_object('sub', pB, 'role', 'authenticated')::text, true);
  perform public.parent_set_voip_token('zz-voip-V', 'zz-fcm-iphone-Z');
  reset role;
  r := r || format(E'
%s  iPhone, second parent logs in: A keeps no Firebase or VoIP address (A: %s / %s)',
    case when (select push_token from public.parents where id = pA) is null
          and (select voip_token from public.parents where id = pA) is null
          and (select push_token from public.parents where id = pB) = 'zz-fcm-iphone-Z'
          and (select voip_token from public.parents where id = pB) = 'zz-voip-V' then 'PASS' else 'FAIL' end,
    coalesce((select push_token from public.parents where id = pA), 'none'),
    coalesce((select voip_token from public.parents where id = pA), 'none'));
  -- An Android parent on the same address (iPhone only path above): also moved.
  update public.parents set push_token = 'zz-fcm-iphone-Z' where id = pA;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', pB, 'role', 'authenticated')::text, true);
  perform public.parent_set_voip_token('zz-voip-V', 'zz-fcm-iphone-Z');
  reset role;
  r := r || format(E'
%s  iPhone save takes the Firebase address from any other parent',
    case when (select push_token from public.parents where id = pA) is null then 'PASS' else 'FAIL' end);
  -- No address shared between two parents is left in the real data.
  r := r || format(E'
%s  no iPhone address shared with another parent (%s)',
    case when not exists (select 1 from public.parents p join public.parents q on q.id <> p.id
                           and q.voip_token is not null and q.voip_push_token = p.push_token
                          where p.id not in (pA, pB) and q.id not in (pA, pB)) then 'PASS' else 'FAIL' end,
    (select count(*) from public.parents p join public.parents q on q.id <> p.id
       and q.voip_token is not null and q.voip_push_token = p.push_token
      where p.id not in (pA, pB) and q.id not in (pA, pB)));

  raise exception 'TEST RESULT: % passed, % failed%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    r;
end;
$$;
