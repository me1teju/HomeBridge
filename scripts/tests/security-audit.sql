-- Security audit fixes (migration 20261205181015_security_audit_fixes). Changes nothing: rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/security-audit.sql
do $$
declare
  r text := '';
  v_zone uuid := gen_random_uuid();
  v_super uuid := gen_random_uuid();
  v_kiosk uuid;
  v_res json;
  v_ok boolean;
  v_txt text;
  i int;
  f text;
begin
  -- ---- 1. throttle_ok / throttle_note ----
  for i in 1..3 loop perform public.throttle_note('zz-test:a', true); end loop;
  r := r || format(E'\n%s  3 tries reach a limit of 3',
    case when not public.throttle_ok('zz-test:a', 3, interval '1 hour')
          and public.throttle_ok('zz-test:a', 4, interval '1 hour') then 'PASS' else 'FAIL' end);
  perform public.throttle_note('zz-test:b', true);
  perform public.throttle_note('zz-test:b', false);
  r := r || format(E'\n%s  failures-only counts only failed tries',
    case when public.throttle_ok('zz-test:b', 2, interval '1 hour', true)
          and not public.throttle_ok('zz-test:b', 1, interval '1 hour', true) then 'PASS' else 'FAIL' end);
  update public.login_attempts set at = now() - interval '2 hours' where key = 'zz-test:a';
  r := r || format(E'\n%s  old tries fall out of the window',
    case when public.throttle_ok('zz-test:a', 1, interval '1 hour') then 'PASS' else 'FAIL' end);

  -- ---- 2. request_ip: only Cloudflare's header counts; X-Forwarded-For is ignored (2026-12-06) ----
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.7","x-forwarded-for":"198.51.100.1, 10.0.0.1"}', true);
  v_txt := public.request_ip();
  perform set_config('request.headers', '{"x-forwarded-for":"198.51.100.1, 10.0.0.1"}', true);
  r := r || format(E'\n%s  request_ip picks cf-connecting-ip, and ignores a caller''s X-Forwarded-For (null without Cloudflare''s header)',
    case when v_txt = '203.0.113.7' and public.request_ip() is null then 'PASS' else 'FAIL' end);

  -- ---- 3. The three logged-out checks: 60 per hour per network, then refused ----
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  foreach f in array array['parent_email_exists', 'staff_email_exists', 'parent_signup_status'] loop
    perform set_config('request.headers', format('{"cf-connecting-ip":"203.0.113.%s"}', 10 + length(f) + ascii(f)), true);
    v_ok := true;
    for i in 1..60 loop
      begin
        execute format('select public.%I(%L)', f, case when f = 'parent_signup_status' then '+910000000001' else 'nobody@example.invalid' end);
      exception when others then
        if sqlerrm like 'Too many tries%' then v_ok := false; end if;  -- other messages are normal answers
      end;
    end loop;
    begin
      execute format('select public.%I(%L)', f, 'nobody@example.invalid');
      v_txt := 'allowed';
    exception when others then
      v_txt := sqlerrm;
    end;
    r := r || format(E'\n%s  %s: 60 calls allowed, 61st refused', case when v_ok and v_txt like 'Too many tries%' then 'PASS' else 'FAIL' end, f);
  end loop;
  -- another network is not affected
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.250"}', true);
  r := r || format(E'\n%s  a different network can still check',
    case when public.parent_email_exists('nobody@example.invalid') = false then 'PASS' else 'FAIL' end);
  -- a "not a contact" answer is counted too (the old raising check lost those)
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.251"}', true);
  v_res := public.parent_signup_status('+910000000001');
  r := r || format(E'
%s  signup status answers "not a contact" without raising',
    case when (v_res->>'ok')::boolean = false and v_res->>'error' like 'This number isn''t added%' then 'PASS' else 'FAIL' end);
  reset role;
  r := r || format(E'
%s  that "not a contact" answer was counted',
    case when (select count(*) from public.login_attempts where key = 'signup-check-ip:203.0.113.251') = 1 then 'PASS' else 'FAIL' end);
  perform set_config('role', 'anon', true);
  i := 0;
  -- anon still can't touch the limit tables or helpers
  foreach f in array array[
    'select count(*) from public.login_attempts',
    'select public.throttle_ok(''x'', 1, interval ''1 hour'')',
    'select public.throttle_note(''x'', true)',
    'select public.internal_fn_secret()',
    'select public.internal_fn_headers()',
    'select public.check_lookup_limit(''x'')',
    'select public.parent_signup_check(''+910000000001'')'
  ] loop
    begin
      execute f;
      r := r || format(E'\nFAIL  anon was ALLOWED: %s', f);
    exception when others then
      r := r || format(E'\nPASS  anon refused: %s', left(f, 45));
    end;
  end loop;
  reset role;
  perform set_config('request.headers', '{}', true);

  -- ---- 4. Campus login: same message for an unknown ID and a wrong PIN ----
  insert into auth.users (id, email, aud, role)
  values (v_zone, 'zone-' || v_zone || '@zones.homebridge.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, login_id, is_active)
  values (v_zone, 'Test Zone', 'operator', 'ZZTEST-98', true);
  insert into public.zone_secrets (staff_id, pin_encrypted, pin_set_at)
  values (v_zone, extensions.pgp_sym_encrypt('123456', public.zone_pin_key()), now());
  v_res := public.zone_login_check('ZZTEST-NOPE', '123456');
  v_txt := v_res->>'error';
  v_res := public.zone_login_check('ZZTEST-98', '000000');
  r := r || format(E'\n%s  unknown Campus ID and wrong PIN give the same message (%s)',
    case when v_txt = 'Wrong Campus ID or PIN.' and v_res->>'error' = v_txt then 'PASS' else 'FAIL' end, v_txt);
  for i in 1..4 loop v_res := public.zone_login_check('ZZTEST-98', '000000'); end loop;
  r := r || format(E'\n%s  5 wrong PINs still lock the campus',
    case when v_res->>'error' like '%locked for 15 minutes%' then 'PASS' else 'FAIL' end);

  -- ---- 5. Kiosk unlock PIN: 6 to 8 digits ----
  insert into auth.users (id, email, aud, role)
  values (v_super, 'zz-super-' || v_super || '@example.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, is_active) values (v_super, 'Test Super', 'super_user', true);
  insert into public.kiosks (name) values ('ZZ test kiosk') returning id into v_kiosk;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated')::text, true);
  begin
    perform public.set_kiosk_pin(v_kiosk, '1234');
    v_txt := 'allowed';
  exception when others then
    v_txt := sqlerrm;
  end;
  r := r || format(E'\n%s  4-digit kiosk PIN refused (%s)', case when v_txt like '%6 to 8 digits%' then 'PASS' else 'FAIL' end, v_txt);
  begin
    perform public.set_kiosk_pin(v_kiosk, '123456');
    v_txt := 'ok';
  exception when others then
    v_txt := sqlerrm;
  end;
  reset role;
  r := r || format(E'\n%s  6-digit kiosk PIN accepted and stored as a hash',
    case when v_txt = 'ok' and (select extensions.crypt('123456', unlock_pin_hash) = unlock_pin_hash
                                  from public.kiosks where id = v_kiosk) then 'PASS' else 'FAIL' end);

  -- ---- 6. Shared secret for database -> Edge Function calls ----
  r := r || format(E'\n%s  secret exists (64 hex characters) and is in the headers',
    case when public.internal_fn_secret() ~ '^[0-9a-f]{64}$'
          and public.internal_fn_headers() ->> 'x-internal-secret' = public.internal_fn_secret() then 'PASS' else 'FAIL' end);
  select prosrc into v_txt from pg_proc where oid = 'public.request_push(jsonb)'::regprocedure;
  r := r || format(E'\n%s  request_push sends the secret', case when v_txt like '%internal_fn_headers()%' then 'PASS' else 'FAIL' end);
  select prosrc into v_txt from pg_proc where oid = 'public.bill_all_calls()'::regprocedure;
  r := r || format(E'\n%s  bill_all_calls sends the secret', case when v_txt like '%internal_fn_headers()%' then 'PASS' else 'FAIL' end);

  -- Short summary (the full list is long): number of PASS lines, then every FAIL line.
  raise exception 'TEST RESULT: % PASS, % FAIL%', 
    (select count(*) from regexp_split_to_table(r, E'
') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'
') l where l like 'FAIL%'),
    coalesce((select string_agg(E'
' || l, '') from regexp_split_to_table(r, E'
') l where l like 'FAIL%'), '');
end;
$$;
