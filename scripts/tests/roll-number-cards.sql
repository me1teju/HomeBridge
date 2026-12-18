-- Cards with roll numbers (step 3, 2026-12-17). Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/roll-number-cards.sql
do $$
declare
  r       text := '';
  v_super uuid := (select id from public.staff where role = 'super_user' and is_active and deleted_at is null limit 1);
  v_za    uuid := gen_random_uuid();   -- campus QQX01
  v_zb    uuid := gen_random_uuid();   -- campus QQY01
  v_zo    uuid := gen_random_uuid();   -- old-style campus
  v_ka    uuid := gen_random_uuid();   -- kiosk login (campus A)
  v_kiosk uuid;
  v_yy    text := public.academic_year_digits(now());
  v_res   jsonb;
  v_res2  jsonb;
  v_s1    uuid;
  v_txt   text;
  v_n     int;
  c1 text := 'DD7E0001';  c2 text := 'DD7E0002';  c3 text := 'DD7E0003';
  c4 text := 'DD7E0004';  c5 text := 'DD7E0005';
  p5 jsonb := '[{"name":"Mom","phone":"9000000001"},{"name":"Dad","phone":"9000000002"},
                {"name":"Uncle","phone":"9000000003"},{"name":"Aunt","phone":"9000000004"},
                {"name":"Gran","phone":"9000000005"}]';
  p1 jsonb := '[{"name":"Mom","phone":"9000000011"}]';
begin
  insert into auth.users (id, email, aud, role) values
    (v_za, 'zone-' || v_za || '@zones.homebridge.invalid', 'authenticated', 'authenticated'),
    (v_zb, 'zone-' || v_zb || '@zones.homebridge.invalid', 'authenticated', 'authenticated'),
    (v_zo, 'zone-' || v_zo || '@zones.homebridge.invalid', 'authenticated', 'authenticated'),
    (v_ka, null, 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, login_id, is_active) values
    (v_za, 'Roll Test A', 'operator', 'QQX01', true),
    (v_zb, 'Roll Test B', 'operator', 'QQY01', true),
    (v_zo, 'Roll Test Old', 'operator', 'ZZTEST-94', true);
  insert into public.kiosks (name, operator_id, auth_user_id) values ('ZZ Roll Kiosk', v_za, v_ka)
  returning id into v_kiosk;

  perform set_config('role', 'authenticated', true);

  -- ===== Campus A team =====
  perform set_config('request.jwt.claims', json_build_object('sub', v_za, 'role', 'authenticated')::text, true);

  -- 1. Add a student: card, name, 5 parents, recharge 100.
  v_res := public.add_student_with_card('Ravi Kumar', 'dd:7e:00:01', p5, null, 100);
  v_s1 := (v_res->>'student_id')::uuid;
  r := r || format(E'\n%s  add student → %s', case when (v_res->>'ok')::boolean
                     and v_res->>'student_code' = 'QQX01' || v_yy || '0001' then 'PASS' else 'FAIL ' || v_res::text end,
                   v_res->>'student_code');
  select count(*) into v_n from public.student_contacts where student_id = v_s1;
  r := r || format(E'\n%s  5 parents saved (%s)', case when v_n = 5 then 'PASS' else 'FAIL' end, v_n);
  r := r || format(E'\n%s  100 tokens', case when (v_res->>'balance')::numeric = 100 then 'PASS' else 'FAIL ' || (v_res->>'balance') end);
  select count(*) into v_n from public.student_cards where card_uid = c1 and student_id = v_s1 and status = 'active';
  r := r || format(E'\n%s  card linked', case when v_n = 1 then 'PASS' else 'FAIL' end);

  -- 2. Refusals.
  v_res := public.add_student_with_card('Six', c2, p5 || '[{"name":"X","phone":"9000000006"}]'::jsonb);
  r := r || format(E'\n%s  6 parents refused', case when v_res->>'error' = 'invalid_parents' then 'PASS' else 'FAIL ' || v_res::text end);
  v_res := public.add_student_with_card('', c2, p1);
  r := r || format(E'\n%s  no name refused', case when v_res->>'error' = 'name_required' then 'PASS' else 'FAIL ' || v_res::text end);
  v_res := public.add_student_with_card('Copy', c1, p1);
  r := r || case when v_res->>'error' = 'card_in_use' and v_res->>'message' like '%Ravi Kumar (QQX01' || v_yy || '0001)%'
                 then E'\nPASS  card already used (names owner)' else format(E'\nFAIL  card used: %s', v_res) end;

  -- 3. Second student counts up.
  v_res := public.add_student_with_card('Second', c2, p1);
  r := r || format(E'\n%s  second student → %s', case when v_res->>'student_code' = 'QQX01' || v_yy || '0002' then 'PASS' else 'FAIL ' || v_res::text end,
                   v_res->>'student_code');

  -- 4. Name can change, roll number can't.
  begin
    perform public.update_student(v_s1, 'QQX01' || v_yy || '0001', 'Ravi K');
    r := r || E'\nPASS  name change works';
  exception when others then r := r || format(E'\nFAIL  name change: %s', sqlerrm);
  end;
  begin
    perform public.update_student(v_s1, 'QQX01' || v_yy || '0099', 'Ravi K');
    r := r || E'\nFAIL  roll number was changed';
  exception when others then
    r := r || case when sqlerrm like '%can''t be changed%' then E'\nPASS  roll number can''t change' else format(E'\nFAIL  %s', sqlerrm) end;
  end;

  -- 5. Old functions only ask for an app update; create_student is closed.
  v_res := public.create_student_with_card('ABC123', 'Old app', c3, p1);
  v_res2 := public.replace_card(v_s1, c3, 'lost');
  r := r || format(E'\n%s  old Add student / Replace card ask for an update',
                   case when v_res->>'error' = 'app_update_needed' and v_res2->>'error' = 'app_update_needed' then 'PASS' else 'FAIL' end);
  v_res := public.assign_card(v_s1, c3);
  v_res2 := public.preview_card_change(v_s1, c3, 'give');
  r := r || format(E'\n%s  old Give card / preview ask for an update',
                   case when v_res->>'error' = 'app_update_needed' and v_res2->>'error' = 'app_update_needed' then 'PASS' else 'FAIL' end);
  begin
    perform public.create_student('ABC124', 'Typed ID', null);
    r := r || E'\nFAIL  campus team called create_student';
  exception when others then r := r || E'\nPASS  create_student closed to apps';
  end;

  -- ===== Campus B team =====
  perform set_config('request.jwt.claims', json_build_object('sub', v_zb, 'role', 'authenticated')::text, true);
  v_res := public.add_student_with_card('B student', c1, p1);
  r := r || format(E'\n%s  other campus''s card: no name shown', case when v_res->>'error' = 'card_in_use'
                     and v_res->>'message' like '%another campus%' and v_res->>'name' is null then 'PASS' else 'FAIL ' || v_res::text end);
  v_res := public.block_card('QQX01' || v_yy || '0001', 'lost');
  r := r || format(E'\n%s  other campus can''t block it', case when v_res->>'error' = 'student_not_found' then 'PASS' else 'FAIL ' || v_res::text end);

  -- ===== Old-style campus =====
  perform set_config('request.jwt.claims', json_build_object('sub', v_zo, 'role', 'authenticated')::text, true);
  v_res := public.add_student_with_card('Old campus kid', c3, p1);
  r := r || format(E'\n%s  old-style campus refused', case when v_res->>'error' = 'old_campus_id' then 'PASS' else 'FAIL ' || v_res::text end);

  -- ===== Kiosk: Ravi logs in with his card =====
  perform set_config('request.jwt.claims', json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);
  reset role;
  update public.kiosks set login_mode = 'card' where id = v_kiosk;
  perform set_config('role', 'authenticated', true);
  v_res := public.kiosk_card_login(c1);
  r := r || format(E'\n%s  card login works', case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL ' || v_res::text end);

  -- ===== Campus A blocks Ravi's lost card =====
  perform set_config('request.jwt.claims', json_build_object('sub', v_za, 'role', 'authenticated')::text, true);
  v_res := public.block_card(' qqx01' || v_yy || '0001 ', 'lost');
  r := r || format(E'\n%s  campus blocks the card', case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL ' || v_res::text end);
  reset role;
  select count(*) into v_n from public.kiosk_sessions where student_id = v_s1 and ended_at is null;
  r := r || format(E'\n%s  kiosk session ended (%s open)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);
  select balance into v_txt from public.students where id = v_s1;
  r := r || format(E'\n%s  tokens kept (%s)', case when v_txt::numeric = 100 then 'PASS' else 'FAIL' end, v_txt);
  perform set_config('role', 'authenticated', true);
  v_res := public.block_card('QQX01' || v_yy || '0001', 'lost');
  r := r || format(E'\n%s  second block: already blocked', case when v_res->>'error' = 'already_blocked' then 'PASS' else 'FAIL ' || v_res::text end);
  begin
    perform public.recharge_student_by_card(v_s1, c1, 50);
    r := r || E'\nFAIL  blocked card was recharged';
  exception when others then r := r || E'\nPASS  blocked card can''t be recharged';
  end;
  v_res := public.add_student_with_card('Finder', c1, p1);
  r := r || format(E'\n%s  blocked card can''t go to a new student', case when v_res->>'error' = 'card_blocked' then 'PASS' else 'FAIL ' || v_res::text end);

  -- Kiosk refuses the blocked card.
  perform set_config('request.jwt.claims', json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);
  v_res := public.kiosk_card_login(c1);
  r := r || format(E'\n%s  kiosk refuses blocked card', case when not (v_res->>'ok')::boolean and v_res->>'message' like '%blocked%' then 'PASS' else 'FAIL ' || v_res::text end);

  -- Lost card: Ravi is added again as a new student with a new card.
  perform set_config('request.jwt.claims', json_build_object('sub', v_za, 'role', 'authenticated')::text, true);
  v_res := public.add_student_with_card('Ravi Kumar', c3, p1, null, 50);
  r := r || format(E'\n%s  Ravi again with a new card → %s (old one keeps 100)',
                   case when v_res->>'student_code' = 'QQX01' || v_yy || '0003' and (v_res->>'balance')::numeric = 50 then 'PASS' else 'FAIL ' || v_res::text end,
                   v_res->>'student_code');

  -- Unblock: campus team can't, super user can.
  v_res := public.unblock_card('QQX01' || v_yy || '0001');
  r := r || format(E'\n%s  campus team can''t unblock', case when v_res->>'error' = 'not_allowed' then 'PASS' else 'FAIL ' || v_res::text end);
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_res := public.unblock_card('QQX01' || v_yy || '0001');
  r := r || format(E'\n%s  super user unblocks', case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL ' || v_res::text end);
  v_res := public.unblock_card('QQX01' || v_yy || '0001');
  r := r || format(E'\n%s  second unblock: not blocked', case when v_res->>'error' = 'has_active_card' then 'PASS' else 'FAIL ' || v_res::text end);
  reset role;
  select string_agg(event, ',' order by id) into v_txt from public.card_events where card_uid = c1;
  r := r || format(E'\n%s  history: %s', case when v_txt = 'given,blocked,unblocked' then 'PASS' else 'FAIL' end, v_txt);

  -- Deleted student's card can be given to a new student.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_za, 'role', 'authenticated')::text, true);
  select id into v_s1 from public.students where student_code = 'QQX01' || v_yy || '0002';
  perform public.delete_student(v_s1);
  v_res := public.add_student_with_card('Gets freed card', c2, p1);
  r := r || format(E'\n%s  freed card reused → %s', case when v_res->>'student_code' = 'QQX01' || v_yy || '0004' then 'PASS' else 'FAIL ' || v_res::text end,
                   v_res->>'student_code');

  -- Super user: must choose the campus.
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_res := public.add_student_with_card('Super add', c4, p1);
  r := r || format(E'\n%s  super user must choose campus', case when v_res->>'error' = 'campus_required' then 'PASS' else 'FAIL ' || v_res::text end);
  v_res := public.add_student_with_card('Super add', c4, p1, v_zb);
  r := r || format(E'\n%s  super user adds to QQY01 → %s', case when v_res->>'student_code' = 'QQY01' || v_yy || '0001' then 'PASS' else 'FAIL ' || v_res::text end,
                   v_res->>'student_code');
  reset role;

  -- Parent fee switched ON (50 each): the recharge must cover the fees.
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.super_set_contact_fee(true, 50);
  perform set_config('request.jwt.claims', json_build_object('sub', v_za, 'role', 'authenticated')::text, true);
  v_res := public.add_student_with_card('Fee kid', c5,
             '[{"name":"Mom","phone":"9000000021"},{"name":"Dad","phone":"9000000022"}]'::jsonb);
  r := r || format(E'\n%s  fee on, no recharge → recharge_needed', case when v_res->>'error' = 'recharge_needed' then 'PASS' else 'FAIL ' || v_res::text end);
  v_res := public.add_student_with_card('Fee kid', c5,
             '[{"name":"Mom","phone":"9000000021"},{"name":"Dad","phone":"9000000022"}]'::jsonb, null, 200);
  r := r || format(E'\n%s  fee on, recharge 200 → %s tokens left', case when (v_res->>'balance')::numeric = 100 then 'PASS' else 'FAIL ' || v_res::text end,
                   v_res->>'balance');
  reset role;
  select count(*) into v_n from public.contact_fees where student_id = (v_res->>'student_id')::uuid;
  r := r || format(E'\n%s  2 fee rows (%s)', case when v_n = 2 then 'PASS' else 'FAIL' end, v_n);

  -- Import is switched off.
  insert into public.student_import (zone, student_id, name) values ('QQX01', 'IMP001', 'Imported')
  returning import_status into v_txt;
  r := r || format(E'\n%s  import refused (%s)', case when v_txt = 'error' then 'PASS' else 'FAIL' end, v_txt);

  -- Long output gets cut off: show the number of passes, then every line that isn't a pass.
  raise exception 'TEST RESULT: % PASS%', (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    coalesce((select string_agg(l, E'\n') from regexp_split_to_table(r, E'\n') l where l <> '' and l not like 'PASS%'), '') ;
end;
$$;
