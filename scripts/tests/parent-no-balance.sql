-- Parents never see a student's tokens (2026-12-01): no low-balance alerts, no balance in
-- parent_home(), and no direct read of the students table. Zones still see their students.
-- Since 2026-12-16 parent_home() doesn't return the student ID at all.
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/parent-no-balance.sql
do $$
declare
  r text := '';
  u_parent uuid := gen_random_uuid();
  v_zone uuid;
  s uuid;
  v_n int;
  v_home json;
begin
  select id into v_zone from public.staff
   where role = 'operator' and is_active and deleted_at is null limit 1;
  insert into auth.users (id, email, aud, role, email_confirmed_at)
  values (u_parent, 'zznobal@example.invalid', 'authenticated', 'authenticated', now());
  insert into public.students (student_code, full_name, zone_id)
  values ('ZZNOBAL-01', 'No Balance Test', v_zone) returning id into s;
  insert into public.student_contacts (student_id, slot, contact_name, phone)
  values (s, 1, 'Mother', '+910000099911');

  -- 1. Balance drops from 100 to 10: no alert is made for anyone.
  update public.students set balance = 100 where id = s;
  update public.students set balance = 10 where id = s;
  select count(*) into v_n from public.notifications where student_id = s;
  r := r || format(E'\n%s balance below 20: %s alerts (expected 0)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);

  -- 2. As the parent.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', u_parent, 'role', 'authenticated')::text, true);
  perform public.register_parent('0000099911', 'Test Mother');
  v_home := public.parent_home();
  r := r || format(E'\n%s parent_home lists the student without a balance (%s)',
    case when json_array_length(v_home->'students') = 1 and (v_home->'students'->0->'balance') is null
              and v_home->'students'->0->>'name' = 'No Balance Test' then 'PASS' else 'FAIL' end,
    v_home->'students'->0);
  -- Since 2026-12-16 (security audit run 2) parents don't get the student ID at all.
  r := r || format(E'\n%s parent_home has no student ID (students: %s)',
    case when (v_home->'students'->0->'code') is null and position('ZZNOBAL' in v_home::text) = 0
         then 'PASS' else 'FAIL' end,
    v_home->'students');
  select count(*) into v_n from public.students where id = s;
  r := r || format(E'\n%s parent reads the students table: %s rows (expected 0)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);
  select count(*) into v_n from public.student_contacts where student_id = s;
  r := r || format(E'\n%s parent still sees their own contact row: %s', case when v_n = 1 then 'PASS' else 'FAIL' end, v_n);

  -- 3. As the student's zone: still sees the student and balance.
  perform set_config('request.jwt.claims', json_build_object('sub', v_zone, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.students where id = s and balance = 10;
  r := r || format(E'\n%s zone sees the student and balance: %s', case when v_n = 1 then 'PASS' else 'FAIL' end, v_n);

  raise exception 'TEST RESULT: %', r;
end $$;
