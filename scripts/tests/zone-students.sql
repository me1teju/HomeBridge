-- Zone students (2026-11-28): students belong to one zone; kiosks and zones only
-- serve their own students. Changes nothing: everything is rolled back.
-- Since 2026-12-17 students are added only with a card (add_student_with_card) and get a
-- roll number, so the campuses here have campus codes (QQA01, QQB01).
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/zone-students.sql
do $$
declare
  r text := '';
  v_za uuid := gen_random_uuid();   -- zone A
  v_zb uuid := gen_random_uuid();   -- zone B
  v_ka uuid := gen_random_uuid();   -- kiosk A's login
  v_kb uuid := gen_random_uuid();   -- kiosk B's login
  v_kiosk_a uuid;
  v_super uuid;
  v_st public.students;
  v_st2 public.students;
  v_res json;
  v_add jsonb;
  v_a1 text;                        -- roll number of the first student
  v_a2 text;                        -- roll number of the student who stays in A
  v_n int;
  f text;
  mum jsonb := '[{"name":"Test Mum","phone":"9000000001"}]';
  su  text;
begin
  insert into auth.users (id, email, aud, role) values
    (v_za, 'zone-' || v_za || '@zones.homebridge.invalid', 'authenticated', 'authenticated'),
    (v_zb, 'zone-' || v_zb || '@zones.homebridge.invalid', 'authenticated', 'authenticated');
  insert into auth.users (id, aud, role, is_anonymous) values
    (v_ka, 'authenticated', 'authenticated', true),
    (v_kb, 'authenticated', 'authenticated', true);
  insert into public.staff (id, full_name, role, login_id, is_active) values
    (v_za, 'Test Zone A', 'operator', 'QQA01', true),
    (v_zb, 'Test Zone B', 'operator', 'QQB01', true);
  insert into public.kiosks (name, auth_user_id, operator_id, is_enabled)
  values ('Test kiosk A', v_ka, v_za, true) returning id into v_kiosk_a;
  insert into public.kiosks (name, auth_user_id, operator_id, is_enabled)
  values ('Test kiosk B', v_kb, v_zb, true);
  select id into v_super from public.staff
   where role = 'super_user' and is_active and deleted_at is null limit 1;
  su := json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text;

  -- 0. Every existing student got a zone.
  select count(*) into v_n from public.students where zone_id is null;
  r := r || format(E'\n%s  existing students all have a zone (%s without)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);

  -- 1. Zone A adds a student → it lands in zone A (the zone it asks for is ignored).
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_za, 'role', 'authenticated')::text, true);
  v_add := public.add_student_with_card('Test Student A1', 'DA7E0001', mum, v_zb);
  select * into v_st from public.students where id = (v_add->>'student_id')::uuid;
  v_a1 := v_st.student_code;
  r := r || format(E'\n%s  zone A''s new student is in zone A (%s)', case when v_st.zone_id = v_za then 'PASS' else 'FAIL ' || v_add::text end, v_a1);
  reset role;  -- apps can't call the old recharge since 2026-12-02 (card only); tests still use it to set up a balance
  perform public.recharge_student(v_a1, 100);
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.student_contacts where student_id = v_st.id;
  r := r || format(E'\n%s  zone A recharges and sees the contact', case when v_n = 1 then 'PASS' else 'FAIL' end);

  -- 2. Zone B can't see, recharge or change zone A's student.
  perform set_config('request.jwt.claims', json_build_object('sub', v_zb, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.students where id = v_st.id;
  r := r || format(E'\n%s  zone B can''t see the student', case when v_n = 0 then 'PASS' else 'FAIL' end);
  select count(*) into v_n from public.student_contacts where student_id = v_st.id;
  r := r || format(E'\n%s  zone B can''t see the contacts', case when v_n = 0 then 'PASS' else 'FAIL' end);
  foreach f in array array[
    format('select public.recharge_student(%L, 50)', v_a1),
    format('select public.update_student(%L, %L, ''Renamed'')', v_st.id, v_a1),
    format('select public.set_student_blocked(%L, true, ''x'')', v_st.id),
    format('select public.set_student_contact(%L, 2::smallint, ''X'', ''9000000002'')', v_st.id),
    format('select public.remove_student_contact(%L, 1::smallint)', v_st.id),
    format('select public.delete_student(%L)', v_st.id),
    format('select public.super_set_student_zone(%L, %L)', v_st.id, v_zb)
  ] loop
    begin
      execute f;
      r := r || format(E'\nFAIL  zone B was ALLOWED: %s', f);
    exception when others then
      r := r || format(E'\nPASS  zone B refused: %s', sqlerrm);
    end;
  end loop;
  v_add := public.block_card(v_a1, 'lost');
  r := r || format(E'\n%s  zone B can''t block the card', case when v_add->>'error' = 'student_not_found' then 'PASS' else 'FAIL' end);

  -- 3. Kiosk login: only at a kiosk of the student's own zone.
  perform set_config('request.jwt.claims', json_build_object('sub', v_kb, 'role', 'authenticated')::text, true);
  begin
    perform public.kiosk_student_login(v_a1);
    r := r || E'\nFAIL  zone B kiosk let the student log in';
  exception when others then
    r := r || format(E'\nPASS  zone B kiosk refused: %s', sqlerrm);
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);
  v_res := public.kiosk_student_login(v_a1);
  r := r || format(E'\n%s  zone A kiosk logs the student in', case when v_res->>'session_id' is not null then 'PASS' else 'FAIL' end);

  -- 4. Super user: must choose a zone when adding; can move a student (balance goes along).
  perform set_config('request.jwt.claims', su, true);
  v_add := public.add_student_with_card('No zone', 'DA7E0002', mum);
  r := r || format(E'\n%s  super user must choose a zone', case when v_add->>'error' = 'campus_required' then 'PASS' else 'FAIL ' || v_add::text end);
  v_add := public.add_student_with_card('Super made', 'DA7E0002', mum, v_zb);
  select * into v_st2 from public.students where id = (v_add->>'student_id')::uuid;
  r := r || format(E'\n%s  super user adds a student to zone B (%s)', case when v_st2.zone_id = v_zb then 'PASS' else 'FAIL' end, v_st2.student_code);
  v_st2 := public.super_set_student_zone(v_st.id, v_zb);
  r := r || format(E'\n%s  super user moves the student to zone B, balance kept (%s)',
    case when v_st2.zone_id = v_zb and v_st2.balance = 100 then 'PASS' else 'FAIL' end, v_st2.balance);
  r := r || format(E'\n%s  the roll number stays the same after the move', case when v_st2.student_code = v_a1 then 'PASS' else 'FAIL' end);
  select count(*) into v_n from public.kiosk_sessions where student_id = v_st.id and ended_at is null;
  r := r || format(E'\n%s  the move logs the student out of the zone A kiosk', case when v_n = 0 then 'PASS' else 'FAIL' end);
  perform set_config('request.jwt.claims', json_build_object('sub', v_kb, 'role', 'authenticated')::text, true);
  v_res := public.kiosk_student_login(v_a1);
  r := r || format(E'\n%s  now the zone B kiosk logs them in', case when v_res->>'session_id' is not null then 'PASS' else 'FAIL' end);

  -- 5. Zone A no longer sees the student; zone B does and can recharge.
  perform set_config('request.jwt.claims', json_build_object('sub', v_za, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.students where id = v_st.id;
  r := r || format(E'\n%s  zone A no longer sees the moved student', case when v_n = 0 then 'PASS' else 'FAIL' end);
  perform set_config('request.jwt.claims', json_build_object('sub', v_zb, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.students where id = v_st.id;
  r := r || format(E'\n%s  zone B sees the moved student', case when v_n = 1 then 'PASS' else 'FAIL' end);

  -- 6. Moving a kiosk to another zone logs out a student of the old zone.
  perform set_config('request.jwt.claims', su, true);
  v_add := public.add_student_with_card('Stays in A', 'DA7E0003', mum, v_za);
  v_a2 := v_add->>'student_code';
  perform set_config('request.jwt.claims', json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);
  perform public.kiosk_student_login(v_a2);
  perform set_config('request.jwt.claims', su, true);
  perform public.set_kiosk_operator(v_kiosk_a, v_zb);
  select count(*) into v_n from public.kiosk_sessions ks join public.students s on s.id = ks.student_id
   where s.student_code = v_a2 and ks.ended_at is null;
  r := r || format(E'\n%s  kiosk moved to zone B logs out the zone A student', case when v_n = 0 then 'PASS' else 'FAIL' end);

  -- 7. Removing a zone that still has students needs a zone to take them over.
  begin
    perform public.super_remove_zone(v_za, null);
    r := r || E'\nFAIL  zone A removed while it still had students';
  exception when others then
    r := r || format(E'\nPASS  remove refused: %s', sqlerrm);
  end;
  perform public.super_remove_zone(v_za, v_zb);
  select count(*) into v_n from public.students where student_code = v_a2 and zone_id = v_zb;
  r := r || format(E'\n%s  removing zone A moves its students to zone B', case when v_n = 1 then 'PASS' else 'FAIL' end);
  v_res := public.super_list_zones();
  select (z->>'students')::int into v_n from json_array_elements(v_res) z where z->>'id' = v_zb::text;
  r := r || format(E'\n%s  zone list shows zone B has 3 students (%s)', case when v_n = 3 then 'PASS' else 'FAIL' end, v_n);

  reset role;
  -- Short summary first (the CLI cuts long results), then only the failures.
  raise exception 'TEST RESULT: % passed, % failed%',
    (select count(*) from regexp_matches(r, E'\nPASS', 'g')),
    (select count(*) from regexp_matches(r, E'\nFAIL', 'g')),
    coalesce((select string_agg(l, E'\n') from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'), '');
end $$;
