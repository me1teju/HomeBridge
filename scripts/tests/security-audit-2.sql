-- Security audit, second pass (migration 20261206062428_security_audit_round2). Changes nothing: rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/security-audit-2.sql
do $$
declare
  r       text := '';
  v_super uuid := gen_random_uuid();
  v_zone  uuid := gen_random_uuid();
  v_kuser uuid := gen_random_uuid();
  v_res   json;
  v_txt   text;
  v_ok    boolean;
  i       int;
begin
  -- ---- 1. No TRUNCATE (or anon reading) on the three tables; logged-in reading still works ----
  r := r || format(E'\n%s  anon/authenticated can''t TRUNCATE balance_changes, balance_checks, test_calls',
    case when not has_table_privilege('anon', 'public.balance_changes', 'TRUNCATE')
          and not has_table_privilege('authenticated', 'public.balance_changes', 'TRUNCATE')
          and not has_table_privilege('authenticated', 'public.balance_checks', 'TRUNCATE')
          and not has_table_privilege('authenticated', 'public.test_calls', 'TRUNCATE,TRIGGER,REFERENCES')
          and not has_table_privilege('anon', 'public.test_calls', 'SELECT') then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  logged-in apps can still read them (the read rules decide which rows)',
    case when has_table_privilege('authenticated', 'public.balance_changes', 'SELECT')
          and has_table_privilege('authenticated', 'public.balance_checks', 'SELECT')
          and has_table_privilege('authenticated', 'public.test_calls', 'SELECT') then 'PASS' else 'FAIL' end);
  begin
    truncate public.balance_changes;
    v_txt := 'emptied';
  exception when others then
    v_txt := sqlerrm;
  end;
  r := r || format(E'\n%s  the balance log can''t be emptied, even by the server (%s)',
    case when v_txt like 'Balance log rows can''t be changed%' then 'PASS' else 'FAIL' end, v_txt);

  -- ---- 2. New tables and functions start closed ----
  create table public.zz_audit_new (x int);
  create function public.zz_audit_fn() returns int language sql as 'select 1';
  r := r || format(E'\n%s  a new table gives anon/authenticated no rights',
    case when not has_table_privilege('anon', 'public.zz_audit_new', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
          and not has_table_privilege('authenticated', 'public.zz_audit_new', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
         then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  a new function can''t be run by anon/authenticated',
    case when not has_function_privilege('anon', 'public.zz_audit_fn()', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.zz_audit_fn()', 'EXECUTE') then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  existing app functions are unchanged (kiosk_status, is_super_user still callable)',
    case when has_function_privilege('authenticated', 'public.kiosk_status(text)', 'EXECUTE')
          and has_function_privilege('anon', 'public.is_super_user()', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.staff_mfa_ok()', 'EXECUTE') then 'PASS' else 'FAIL' end);

  -- ---- 3. Kiosk pairing: wrong codes counted per network ----
  insert into auth.users (id, aud, role, is_anonymous) values (v_kuser, 'authenticated', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_kuser, 'role', 'authenticated')::text, true);
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.41"}', true);
  v_ok := true;
  for i in 1..10 loop
    v_res := public.pair_kiosk('0000000' || (i % 10));
    if v_res->>'error' not like 'Wrong or expired%' then v_ok := false; end if;
  end loop;
  v_res := public.pair_kiosk('00000001');
  r := r || format(E'\n%s  10 wrong codes allowed from one network, the 11th refused (%s)',
    case when v_ok and v_res->>'error' like 'Too many wrong codes%' then 'PASS' else 'FAIL' end, v_res->>'error');
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.42"}', true);
  v_res := public.pair_kiosk('00000001');
  r := r || format(E'\n%s  another network can still pair (%s)',
    case when v_res->>'error' like 'Wrong or expired%' then 'PASS' else 'FAIL' end, v_res->>'error');
  reset role;
  perform set_config('request.headers', '{}', true);

  -- ---- 4. Authenticator codes for super users ----
  insert into auth.users (id, email, aud, role)
  values (v_super, 'zz-super-' || v_super || '@example.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, is_active) values (v_super, 'Test Super', 'super_user', true);
  insert into auth.users (id, email, aud, role)
  values (v_zone, 'zone-' || v_zone || '@zones.homebridge.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, login_id, is_active) values (v_zone, 'Test Zone', 'operator', 'ZZTEST-97', true);

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  r := r || format(E'\n%s  super user without an authenticator yet: password login still works',
    case when public.is_super_user() and public.is_admin() then 'PASS' else 'FAIL' end);

  reset role;
  insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
  values (gen_random_uuid(), v_super, 'zz test', 'totp', 'verified', now(), now());
  perform set_config('role', 'authenticated', true);

  -- password only (aal1) after setting up an authenticator: no super-user rights anywhere
  r := r || format(E'\n%s  with an authenticator, password alone: not a super user, not an admin',
    case when not public.is_super_user() and not public.is_admin() then 'PASS' else 'FAIL' end);
  reset role;  -- card_caller is server-only: check it as the server, with the same login
  r := r || format(E'\n%s  ... card functions don''t accept the caller',
    case when (public.card_caller()).id is null then 'PASS' else 'FAIL' end);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.revert_recharge(-1, 'zz');
    v_txt := 'allowed';
  exception when others then v_txt := sqlerrm; end;
  r := r || format(E'\n%s  ... revert_recharge refused (%s)', case when v_txt like 'Only operators%' then 'PASS' else 'FAIL' end, v_txt);
  begin
    perform public.set_student_contact(gen_random_uuid(), 1::smallint, 'x', '+919999999999');
    v_txt := 'allowed';
  exception when others then v_txt := sqlerrm; end;
  r := r || format(E'\n%s  ... set_student_contact refused (%s)', case when v_txt like 'Only admins%' then 'PASS' else 'FAIL' end, v_txt);
  begin
    perform public.revert_contact_fee(-1);
    v_txt := 'allowed';
  exception when others then v_txt := sqlerrm; end;
  r := r || format(E'\n%s  ... revert_contact_fee refused (%s)', case when v_txt like 'Only operators%' then 'PASS' else 'FAIL' end, v_txt);
  begin
    perform public.create_kiosk('zz', 'zz', null);
    v_txt := 'allowed';
  exception when others then v_txt := sqlerrm; end;
  r := r || format(E'\n%s  ... create_kiosk refused (%s)', case when v_txt like 'Only super users%' then 'PASS' else 'FAIL' end, v_txt);
  r := r || format(E'\n%s  ... reads only their own staff row; still counts as staff (can''t become a kiosk or parent)',
    case when (select count(*) from public.staff) = 1 and public.is_staff() then 'PASS' else 'FAIL' end);

  -- with the authenticator code (aal2): everything back
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  r := r || format(E'\n%s  with the authenticator code: super user again (rights, all staff rows)',
    case when public.is_super_user() and public.is_admin()
          and (select count(*) from public.staff) > 1 then 'PASS' else 'FAIL' end);

  -- campuses log in with Campus ID + PIN only (aal1): unchanged
  perform set_config('request.jwt.claims', json_build_object('sub', v_zone, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  r := r || format(E'\n%s  campus logins are unchanged',
    case when public.is_admin() and not public.is_super_user() and public.my_zone_id() = v_zone then 'PASS' else 'FAIL' end);
  reset role;
  -- card functions (server-only, checked as the server with each login)
  v_ok := (public.card_caller()).id = v_zone;
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  r := r || format(E'\n%s  card functions accept a campus login, and a super user with the code',
    case when v_ok and (public.card_caller()).id = v_super then 'PASS' else 'FAIL' end);

  raise exception 'TEST RESULT: % PASS, % FAIL%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    r;
end;
$$;
