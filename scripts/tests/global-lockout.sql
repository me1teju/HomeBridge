-- Kiosk pairing: the "everyone together" limit (200 wrong codes in 10 minutes) only stops networks
-- that made 3 or more wrong tries themselves (migration 20261216064226, security audit run 2 lead 5).
-- (The same rule for Campus logins is in the zone-login Edge Function and isn't covered here.)
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/global-lockout.sql
do $$
declare
  r       text := '';
  v_kuser uuid := gen_random_uuid();
  v_res   json;
  i       int;
begin
  insert into auth.users (id, aud, role, is_anonymous) values (v_kuser, 'authenticated', 'authenticated', true);
  -- Someone has sent 200 wrong codes in the last 10 minutes (the all-kiosks limit is full).
  insert into public.kiosk_pair_failures (auth_uid) select v_kuser from generate_series(1, 200);

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_kuser, 'role', 'authenticated')::text, true);

  -- 1. A network with no wrong tries of its own still gets its code checked (was: refused).
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.61"}', true);
  v_res := public.pair_kiosk('00000001');
  r := r || format(E'\n%s  all-kiosks limit full: a clean network still gets its code checked (%s)',
    case when v_res->>'error' like 'Wrong or expired%' then 'PASS' else 'FAIL' end, v_res->>'error');

  -- 2. ... up to 3 wrong tries; then that network is refused while the limit is full.
  for i in 1..2 loop
    v_res := public.pair_kiosk('00000001');
  end loop;
  v_res := public.pair_kiosk('00000001');
  r := r || format(E'\n%s  ... after its own 3 wrong tries it is refused (%s)',
    case when v_res->>'error' like 'Too many wrong codes%' then 'PASS' else 'FAIL' end, v_res->>'error');

  -- 3. Another clean network is still fine.
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.62"}', true);
  v_res := public.pair_kiosk('00000001');
  r := r || format(E'\n%s  another clean network is still checked (%s)',
    case when v_res->>'error' like 'Wrong or expired%' then 'PASS' else 'FAIL' end, v_res->>'error');

  reset role;
  perform set_config('request.headers', '{}', true);

  raise exception 'TEST RESULT: % passed, % failed%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    r;
end;
$$;
