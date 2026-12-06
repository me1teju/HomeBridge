-- Staff list: a campus sees only its own staff row; a super user sees all (migration 20261206151145).
-- Changes nothing: rolled back. Run from the repo root:
--   supabase db query --remote --yes -f scripts/tests/staff-read.sql
do $$
declare
  r       text := '';
  v_super uuid := gen_random_uuid();
  v_zone  uuid := gen_random_uuid();
  v_zone2 uuid := gen_random_uuid();
begin
  insert into auth.users (id, email, aud, role)
  values (v_super, 'zz-super-' || v_super || '@example.invalid', 'authenticated', 'authenticated'),
         (v_zone,  'zone-' || v_zone  || '@zones.homebridge.invalid', 'authenticated', 'authenticated'),
         (v_zone2, 'zone-' || v_zone2 || '@zones.homebridge.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, is_active) values (v_super, 'Test Super', 'super_user', true);
  insert into public.staff (id, full_name, role, login_id, is_active)
  values (v_zone, 'Test Zone A', 'operator', 'ZZTEST-81', true),
         (v_zone2, 'Test Zone B', 'operator', 'ZZTEST-82', true);

  perform set_config('role', 'authenticated', true);

  -- a campus login
  perform set_config('request.jwt.claims', json_build_object('sub', v_zone, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  r := r || format(E'\n%s  a campus sees only its own staff row (sees %s)',
    case when (select count(*) from public.staff) = 1
          and (select id from public.staff) = v_zone then 'PASS' else 'FAIL' end,
    (select count(*) from public.staff));
  r := r || format(E'\n%s  ... and cannot see the other campus or the super user',
    case when not exists (select 1 from public.staff where id in (v_zone2, v_super)) then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  ... and still has its campus rights (is_admin, my_zone_id)',
    case when public.is_admin() and public.my_zone_id() = v_zone then 'PASS' else 'FAIL' end);

  -- a super user (no authenticator set up yet: allowed while super_mfa_required() is false)
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  r := r || format(E'\n%s  a super user sees all staff rows (both test campuses + itself)',
    case when (select count(*) from public.staff where id in (v_super, v_zone, v_zone2)) = 3 then 'PASS' else 'FAIL' end);

  reset role;
  raise exception 'TEST RESULT: % passed, % failed%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    r;
end;
$$;
