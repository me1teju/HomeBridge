-- Zone login rules (CLAUDE.md section 7, "Zones"). Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/zones.sql
do $$
declare
  r text := '';
  v_zone uuid := gen_random_uuid();
  v_super uuid;
  v_res json;
  v_n int;
  v_txt text;
  i int;
  f text;
begin
  -- A throwaway zone ZZTEST-99 with PIN 123456, logged in on one device.
  insert into auth.users (id, email, aud, role)
  values (v_zone, 'zone-' || v_zone || '@zones.homebridge.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, login_id, is_active)
  values (v_zone, 'Test Zone', 'operator', 'ZZTEST-99', true);
  insert into public.zone_secrets (staff_id, pin_encrypted, pin_set_at)
  values (v_zone, extensions.pgp_sym_encrypt('123456', public.zone_pin_key()), now());
  insert into auth.sessions (id, user_id, created_at, updated_at)
  values (gen_random_uuid(), v_zone, now(), now());
  select id into v_super from public.staff
   where role = 'super_user' and is_active and deleted_at is null limit 1;

  -- 1. Right PIN works (and the Zone ID is tidied: lower case + spaces).
  v_res := public.zone_login_check(' zztest-99 ', '123456');
  r := r || format(E'\n%s  right PIN logs in', case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end);

  -- 2. Wrong PIN 5 times -> locked for 15 minutes; even the right PIN is refused then.
  for i in 1..5 loop
    v_res := public.zone_login_check('ZZTEST-99', '000000');
  end loop;
  r := r || format(E'\n%s  5th wrong PIN locks', case when v_res->>'error' like '%locked for 15 minutes%' then 'PASS' else 'FAIL' end);
  v_res := public.zone_login_check('ZZTEST-99', '123456');
  r := r || format(E'\n%s  right PIN refused while locked',
    case when not (v_res->>'ok')::boolean and v_res->>'error' like 'Too many wrong PINs%15 minute%' then 'PASS' else 'FAIL' end);

  -- 3. A zone can't call super-user functions, nor the login check itself.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_zone, 'role', 'authenticated')::text, true);
  r := r || format(E'\n%s  zone counts as staff (is_admin) but not super user',
    case when public.is_admin() and not public.is_super_user() then 'PASS' else 'FAIL' end);
  foreach f in array array[
    format('select public.super_view_zone_pin(%L)', v_zone),
    format('select public.super_set_zone_pin(%L, ''111111'')', v_zone),
    format('select public.super_set_zone_blocked(%L, false)', v_zone),
    'select public.super_list_zones()',
    'select public.zone_login_check(''ZZTEST-99'', ''123456'')'
  ] loop
    begin
      execute f;
      r := r || format(E'\nFAIL  zone was ALLOWED: %s', f);
    exception when others then
      r := r || E'\nPASS  zone refused';
    end;
  end loop;
  reset role;

  -- 4. Super user changes the PIN -> zone logged out everywhere, lock cleared, new PIN works.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.super_set_zone_pin(v_zone, '654321');
  v_txt := public.super_view_zone_pin(v_zone);
  reset role;
  select count(*) into v_n from auth.sessions where user_id = v_zone;
  r := r || format(E'\n%s  PIN change logs the zone out (%s sessions left)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);
  r := r || format(E'\n%s  super user can view the new PIN', case when v_txt = '654321' then 'PASS' else 'FAIL' end);
  v_res := public.zone_login_check('ZZTEST-99', '654321');
  r := r || format(E'\n%s  new PIN works right away (lock cleared)', case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end);
  v_res := public.zone_login_check('ZZTEST-99', '123456');
  r := r || format(E'\n%s  old PIN refused', case when not (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end);

  -- 5. Bad PIN formats are refused.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin
    perform public.super_set_zone_pin(v_zone, '12ab56');
    r := r || E'\nFAIL  PIN "12ab56" was accepted';
  exception when others then
    r := r || format(E'\nPASS  PIN "12ab56" refused: %s', sqlerrm);
  end;

  reset role;

  -- 6. Blocking logs the zone out and stops logins.
  insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), v_zone, now(), now());
  perform set_config('role', 'authenticated', true);
  perform public.super_set_zone_blocked(v_zone, true);
  reset role;
  select count(*) into v_n from auth.sessions where user_id = v_zone;
  v_res := public.zone_login_check('ZZTEST-99', '654321');
  r := r || format(E'\n%s  blocked zone: logged out (%s sessions), login says "%s"',
    case when v_n = 0 and not (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_n, v_res->>'error');

  raise exception 'TEST RESULT: %', r;
end $$;
