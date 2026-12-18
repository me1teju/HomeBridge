-- Campus codes (step 1 of roll numbers, 2026-12-17). Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/campus-codes.sql
do $$
declare
  r       text := '';
  v_super uuid;
  v_z1    uuid := gen_random_uuid();   -- new campus QQX01
  v_z2    uuid := gen_random_uuid();   -- new campus QQX02 (same letters)
  v_z3    uuid := gen_random_uuid();   -- spare login for refused tries
  v_old   uuid := gen_random_uuid();   -- old-style campus ZZTEST-97
  v_n     int;
  v_txt   text;
begin
  select id into v_super from public.staff
   where role = 'super_user' and is_active and deleted_at is null limit 1;

  -- Throwaway hidden zone logins (same shape create-zone makes).
  insert into auth.users (id, email, aud, role)
  select u, 'zone-' || u || '@zones.homebridge.invalid', 'authenticated', 'authenticated'
    from unnest(array[v_z1, v_z2, v_z3, v_old]) as u;
  -- An old-style campus, as the 3 real ones are today.
  insert into public.staff (id, full_name, role, login_id, is_active)
  values (v_old, 'Old style campus', 'operator', 'ZZTEST-97', true);

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  -- 1. New campus with an old-style ID is refused; 00 is refused; 4 letters refused.
  foreach v_txt in array array['ZZTEST-98', 'QQX00', 'QQXX01', 'QQ01', 'QQX1'] loop
    begin
      perform public.super_create_zone(v_z3, v_txt, 'Test', '123456');
      r := r || format(E'\nFAIL  new campus %s was allowed', v_txt);
    exception when others then
      r := r || case when sqlerrm like 'Campus ID must be 3 letters and 2 numbers%'
                     then format(E'\nPASS  new campus %s refused', v_txt)
                     else format(E'\nFAIL  new campus %s: %s', v_txt, sqlerrm) end;
    end;
  end loop;

  -- 2. QQX01 works (typed in lower case with spaces) and is recorded.
  begin
    perform public.super_create_zone(v_z1, ' qqx01 ', 'Mylapore test', '123456');
    select count(*) into v_n from public.campus_codes where code = 'QQX01' and staff_id = v_z1;
    r := r || format(E'\n%s  QQX01 created and recorded', case when v_n = 1 then 'PASS' else 'FAIL' end);
  exception when others then
    r := r || format(E'\nFAIL  QQX01 refused: %s', sqlerrm);
  end;

  -- 3. QQX01 again is refused.
  begin
    perform public.super_create_zone(v_z3, 'QQX01', 'Copy', '123456');
    r := r || E'\nFAIL  second QQX01 was allowed';
  exception when others then
    r := r || format(E'\n%s  second QQX01 refused', case when sqlerrm like '%already used%' then 'PASS' else 'FAIL' end);
  end;

  -- 4. Same letters, other number: QQX02 works.
  begin
    perform public.super_create_zone(v_z2, 'QQX02', 'Myilai Park test', '123456');
    r := r || E'\nPASS  QQX02 (same letters) created';
  exception when others then
    r := r || format(E'\nFAIL  QQX02 refused: %s', sqlerrm);
  end;

  -- 5. A code can't be changed; the name can.
  begin
    perform public.super_update_zone(v_z1, 'QQX03', 'Mylapore test');
    r := r || E'\nFAIL  QQX01 was changed to QQX03';
  exception when others then
    r := r || format(E'\n%s  QQX01 can''t be changed', case when sqlerrm like '%can''t be changed%' then 'PASS' else 'FAIL' end);
  end;
  begin
    perform public.super_update_zone(v_z1, 'QQX01', 'Mylapore renamed');
    select full_name into v_txt from public.staff where id = v_z1;
    r := r || format(E'\n%s  name change works', case when v_txt = 'Mylapore renamed' then 'PASS' else 'FAIL' end);
  exception when others then
    r := r || format(E'\nFAIL  name change refused: %s', sqlerrm);
  end;

  -- 6. Old-style campus: a name-only change still works.
  begin
    perform public.super_update_zone(v_old, 'ZZTEST-97', 'Old style renamed');
    r := r || E'\nPASS  old-style campus: name change works';
  exception when others then
    r := r || format(E'\nFAIL  old-style name change refused: %s', sqlerrm);
  end;
  -- ...can't move to another old-style ID, nor take a used code...
  foreach v_txt in array array['ZZTEST-96', 'QQX01'] loop
    begin
      perform public.super_update_zone(v_old, v_txt, 'Old style renamed');
      r := r || format(E'\nFAIL  old-style campus moved to %s', v_txt);
    exception when others then
      r := r || format(E'\nPASS  old-style campus can''t move to %s', v_txt);
    end;
  end loop;
  -- ...but can get a free code once, and then it's locked.
  begin
    perform public.super_update_zone(v_old, 'QQX04', 'Old style renamed');
    select count(*) into v_n from public.campus_codes where code = 'QQX04' and staff_id = v_old;
    r := r || format(E'\n%s  old-style campus got code QQX04', case when v_n = 1 then 'PASS' else 'FAIL' end);
  exception when others then
    r := r || format(E'\nFAIL  old-style campus couldn''t get a code: %s', sqlerrm);
  end;
  begin
    perform public.super_update_zone(v_old, 'QQX05', 'Old style renamed');
    r := r || E'\nFAIL  QQX04 was changed again';
  exception when others then
    r := r || E'\nPASS  QQX04 is locked after the change';
  end;

  -- 7. A removed campus's code can never be used again.
  begin
    perform public.super_remove_zone(v_z2, null);
    perform public.super_create_zone(v_z3, 'QQX02', 'Reuse', '123456');
    r := r || E'\nFAIL  removed campus''s QQX02 was reused';
  exception when others then
    r := r || case when sqlerrm like '%was used by a removed campus%'
                   then E'\nPASS  removed campus''s QQX02 can''t be reused'
                   else format(E'\nFAIL  QQX02 reuse: %s', sqlerrm) end;
  end;

  -- 8. Logging in works with the code (lower case too).
  reset role;
  begin
    v_txt := (public.zone_login_check('qqx01', '123456'))->>'ok';
    r := r || format(E'\n%s  campus logs in with qqx01', case when v_txt = 'true' then 'PASS' else 'FAIL' end);
  exception when others then
    r := r || format(E'\nFAIL  login check failed: %s', sqlerrm);
  end;

  -- 9. Even a direct table change can't change a code or take another campus's code.
  begin
    update public.staff set login_id = 'QQX09' where id = v_z1;
    r := r || E'\nFAIL  direct change of QQX01 was allowed';
  exception when others then
    r := r || E'\nPASS  direct change of QQX01 refused';
  end;
  begin
    update public.campus_codes set staff_id = v_old where code = 'QQX01';
    r := r || E'\nFAIL  campus_codes row was changed';
  exception when others then
    r := r || E'\nPASS  campus_codes rows can''t change';
  end;

  -- 10. A campus team sees only its own code and can't add one.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_z1, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.campus_codes;
  r := r || format(E'\n%s  campus team sees only its own code (%s rows)', case when v_n = 1 then 'PASS' else 'FAIL' end, v_n);
  begin
    insert into public.campus_codes (code, staff_id) values ('QQX07', v_z1);
    r := r || E'\nFAIL  campus team added a code';
  exception when others then
    r := r || E'\nPASS  campus team can''t add a code';
  end;
  reset role;

  raise exception 'TEST RESULT: %', r;
end;
$$;
