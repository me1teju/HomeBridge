-- Changing a campus PIN also resets the hidden login's password (migration 20261206152620).
-- Changes nothing: rolled back. Run from the repo root:
--   supabase db query --remote --yes -f scripts/tests/zone-pin-password.sql
do $$
declare
  r       text := '';
  v_super uuid := gen_random_uuid();
  v_zone  uuid := gen_random_uuid();
  v_hash  text;
  v_msg   text;
begin
  insert into auth.users (id, email, aud, role, encrypted_password)
  values (v_super, 'zz-super-' || v_super || '@example.invalid', 'authenticated', 'authenticated', null),
         (v_zone, 'zone-' || v_zone || '@zones.homebridge.invalid', 'authenticated', 'authenticated',
          extensions.crypt('Self-Set-Pass-1', extensions.gen_salt('bf')));
  insert into public.staff (id, full_name, role, is_active) values (v_super, 'Test Super', 'super_user', true);
  insert into public.staff (id, full_name, role, login_id, is_active) values (v_zone, 'Test Zone', 'operator', 'ZZTEST-91', true);
  insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), v_zone, now(), now());

  select encrypted_password into v_hash from auth.users where id = v_zone;
  r := r || format(E'\n%s  before: the self-set password works',
    case when extensions.crypt('Self-Set-Pass-1', v_hash) = v_hash then 'PASS' else 'FAIL' end);

  -- A campus can't change its own PIN.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_zone, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin
    perform public.super_set_zone_pin(v_zone, '135792');
    v_msg := 'allowed';
  exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  a campus can''t change PINs (%s)',
    case when v_msg = 'Only super users can change campus PINs' then 'PASS' else 'FAIL' end, v_msg);

  -- The super user changes the PIN.
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  perform public.super_set_zone_pin(v_zone, '135792');
  reset role;

  select encrypted_password into v_hash from auth.users where id = v_zone;
  r := r || format(E'\n%s  after the PIN change: the self-set password no longer works',
    case when v_hash is not null and extensions.crypt('Self-Set-Pass-1', v_hash) <> v_hash then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  ... the new password is a bcrypt hash (Supabase format)',
    case when v_hash like '$2%' then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  ... and the campus is logged out everywhere',
    case when not exists (select 1 from auth.sessions where user_id = v_zone) then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  ... and the new PIN works for zone login',
    case when (public.zone_login_check('ZZTEST-91', '135792') ->> 'ok')::boolean then 'PASS' else 'FAIL' end);

  raise exception 'TEST RESULT: % passed, % failed%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    r;
end;
$$;
