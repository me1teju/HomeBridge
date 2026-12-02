-- Student cards (2026-12-02): cards, token resets, student import.
-- Needs migrations 20261202094442_student_cards + 20261202094443_student_cards_token_log
-- + 20261202104955_student_cards_link_race + 20261202133623_card_recharge
-- + 20261202134527_history_cards_contacts.
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/student-cards.sql
do $$
declare
  r        text := '';
  v_za     uuid := gen_random_uuid();   -- zone A
  v_zb     uuid := gen_random_uuid();   -- zone B
  v_super  uuid;
  v_s1     uuid; v_s2 uuid; v_s3 uuid; v_sb uuid;
  v_res    jsonb;
  v_n      int;
  v_bal    numeric;
  v_bal2   numeric;
  v_call   uuid;
  v_par    jsonb := '[{"name": "Test Mum", "phone": "9000000001"}]';
  v_par2   jsonb := '[{"name": "Test Dad", "phone": "9000000002"}, {"name": "Test Aunt", "phone": "90000 00003"}]';
  c1 text := 'AA000001';
  c2 text := 'AA000002';
  c3 text := 'AA000003';
  c4 text := 'AA000004';
  c5 text := '04AA0000000005';
  c6 text := 'AA000006';
  f  text;
  v_staff  public.staff;
begin
  insert into auth.users (id, email, aud, role) values
    (v_za, 'zone-' || v_za || '@zones.homebridge.invalid', 'authenticated', 'authenticated'),
    (v_zb, 'zone-' || v_zb || '@zones.homebridge.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, login_id, is_active) values
    (v_za, 'Card Zone A', 'operator', 'ZZCARD-A', true),
    (v_zb, 'Card Zone B', 'operator', 'ZZCARD-B', true);
  select id into v_super from public.staff
   where role = 'super_user' and is_active and deleted_at is null limit 1;

  -- ---------------------------------------------------------------- zone A
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_za, 'role', 'authenticated')::text, true);

  -- 1. Add student with card + parent, in one step; the UID is normalised.
  v_res := public.create_student_with_card('zzc-1', 'Card Student 1', 'aa:00:00 01', v_par);
  v_s1 := (v_res->>'student_id')::uuid;
  r := r || format(E'\n%s  add student with card (%s)', case when (v_res->>'ok')::boolean and v_res->>'card_uid' = c1 then 'PASS' else 'FAIL' end, v_res);
  select count(*) into v_n from public.student_contacts where student_id = v_s1;
  r := r || format(E'\n%s  …and the parent contact was saved (free)', case when v_n = 1 then 'PASS' else 'FAIL' end);
  v_res := public.lookup_card('aa 00 00 01');
  r := r || format(E'\n%s  lookup own card: assigned with details', case when v_res->>'status' = 'assigned' and v_res->>'student_code' = 'ZZC-1' and v_res->>'name' = 'Card Student 1' then 'PASS' else 'FAIL' end);
  v_res := public.lookup_card(c3);
  r := r || format(E'\n%s  lookup unknown card: unassigned', case when v_res->>'status' = 'unassigned' then 'PASS' else 'FAIL' end);
  v_res := public.lookup_card('XYZ');
  r := r || format(E'\n%s  bad card number: invalid_card', case when v_res->>'error' = 'invalid_card' then 'PASS' else 'FAIL' end);

  -- 2. Student ID already used by a student without a card.
  v_s2 := (public.create_student('zzc-2', 'Card Student 2')).id;
  v_res := public.create_student_with_card('ZZC-2', 'Card Student 2', c2, v_par);
  r := r || format(E'\n%s  existing ID without card: student_exists_without_card + id', case when v_res->>'error' = 'student_exists_without_card' and (v_res->>'student_id')::uuid = v_s2 then 'PASS' else 'FAIL' end);
  v_res := public.create_student_with_card('ZZC-1', 'Copy', c3, v_par);
  r := r || format(E'\n%s  existing ID with card: student_exists', case when v_res->>'error' = 'student_exists' then 'PASS' else 'FAIL' end);

  -- 3. First (free) card for a student with none: tokens stay.
  reset role;  -- apps can't call the old recharge since 2026-12-02 (card only); tests still use it to set up a balance
  perform public.recharge_student('ZZC-2', 100);
  perform set_config('role', 'authenticated', true);
  v_res := public.assign_card(v_s2, c2);
  r := r || format(E'\n%s  no parents yet: parents_required', case when v_res->>'error' = 'parents_required' then 'PASS' else 'FAIL' end);
  v_res := public.assign_card(v_s2, c2, v_par2);
  select balance into v_bal from public.students where id = v_s2;
  select count(*) into v_n from public.card_token_resets where student_id = v_s2;
  r := r || format(E'\n%s  first card: linked, balance still 100, no reset (%s, %s, %s)', case when (v_res->>'ok')::boolean and v_bal = 100 and v_n = 0 then 'PASS' else 'FAIL' end, v_res->>'error', v_bal, v_n);
  select count(*) into v_n from public.student_contacts where student_id = v_s2;
  r := r || format(E'\n%s  …and its 2 parent contacts were saved', case when v_n = 2 then 'PASS' else 'FAIL' end);

  -- 4. One card can't be on two students.
  v_s3 := (public.create_student('zzc-3', 'Card Student 3')).id;
  reset role;  -- apps can't call the old recharge since 2026-12-02 (card only); tests still use it to set up a balance
  perform public.recharge_student('ZZC-3', 50);
  perform set_config('role', 'authenticated', true);
  v_res := public.assign_card(v_s3, c1, v_par);
  r := r || format(E'\n%s  card of another student: card_in_use with name and balance', case when v_res->>'error' = 'card_in_use' and v_res->>'name' = 'Card Student 1' and v_res ? 'balance' then 'PASS' else 'FAIL' end);
  select count(*) into v_n from public.student_cards where student_id = v_s3;
  r := r || format(E'\n%s  …and nothing was saved', case when v_n = 0 then 'PASS' else 'FAIL' end);

  -- 5. A student can't have two active cards.
  v_res := public.assign_card(v_s1, c3);
  r := r || format(E'\n%s  second card: student_has_card', case when v_res->>'error' = 'student_has_card' then 'PASS' else 'FAIL' end);

  -- 5b. The table itself refuses both, even for a direct write (as the database owner).
  reset role;
  begin
    insert into public.student_cards (card_uid, student_id, zone_id) values (c1, v_s2, v_za);
    r := r || E'\nFAIL  table allowed the same card twice';
  exception when unique_violation then
    r := r || E'\nPASS  table refuses the same card twice';
  end;
  begin
    insert into public.student_cards (card_uid, student_id, zone_id) values (c3, v_s1, v_za);
    r := r || E'\nFAIL  table allowed two active cards for one student';
  exception when unique_violation then
    r := r || E'\nPASS  table refuses two active cards for one student';
  end;
  begin
    insert into public.student_cards (card_uid) values ('F1:92:98:21');
    r := r || E'\nFAIL  table allowed a card number with colons';
  exception when check_violation then
    r := r || E'\nPASS  table only stores clean capital hex';
  end;
  perform set_config('role', 'authenticated', true);

  -- 6. The app can't write to the card tables or call the reset functions.
  foreach f in array array[
    format('insert into public.student_cards (card_uid, student_id) values (%L, %L)', c3, v_s3),
    format('update public.student_cards set student_id = %L', v_s3),
    'delete from public.student_cards',
    format('select public.card_reset_moved(%L)', v_s1),
    format('select public.card_reset_replaced(%L)', v_s1),
    'insert into public.student_import (zone, student_id, name) values (''ZZCARD-A'', ''ZZC-X'', ''X'')'
  ] loop
    begin
      execute f;
      r := r || format(E'\nFAIL  zone was ALLOWED: %s', f);
    exception when others then
      r := r || format(E'\nPASS  zone refused: %s', left(f, 60));
    end;
  end loop;

  -- 7. Preview a move: shows both resets, changes nothing.
  reset role;  -- apps can't call the old recharge since 2026-12-02 (card only); tests still use it to set up a balance
  perform public.recharge_student('ZZC-1', 50);
  perform set_config('role', 'authenticated', true);
  -- The apps can no longer recharge without a card (old recharge_student switched off, 2026-12-02).
  begin
    perform public.recharge_student('ZZC-1', 50);
    r := r || E'\nFAIL  a campus team could still recharge by student ID (no card)';
  exception when insufficient_privilege then
    r := r || E'\nPASS  recharge by student ID (no card) is switched off for the apps';
  end;
  v_res := public.preview_card_change(v_s3, c1, 'give');
  select balance into v_bal from public.students where id = v_s1;
  r := r || format(E'\n%s  preview move: needs_move, 2 resets, nothing changed (%s)', case when (v_res->>'needs_move')::boolean and jsonb_array_length(v_res->'resets') = 2 and v_bal = 50 then 'PASS' else 'FAIL' end, v_res);

  -- 8. Move card 1 from student 1 to student 3: both balances 0, two history entries.
  v_res := public.assign_card(v_s3, c1, v_par, true);
  select balance into v_bal from public.students where id = v_s1;
  select balance into v_bal2 from public.students where id = v_s3;
  r := r || format(E'\n%s  move: ok, both balances 0 (%s, %s, %s)', case when (v_res->>'ok')::boolean and v_bal = 0 and v_bal2 = 0 then 'PASS' else 'FAIL' end, v_res->>'error', v_bal, v_bal2);
  select count(*) into v_n from public.student_cards where student_id = v_s1 and status = 'active';
  r := r || format(E'\n%s  …student 1 has no card now', case when v_n = 0 then 'PASS' else 'FAIL' end);
  select count(*) into v_n from public.card_token_resets
   where card_uid = c1 and reason = 'card_moved' and student_id in (v_s1, v_s3) and staff_name = 'Card Zone A';
  r := r || format(E'\n%s  …2 card reset entries (%s)', case when v_n = 2 then 'PASS' else 'FAIL' end, v_n);
  select count(*) into v_n from public.card_token_resets where student_id = v_s1 and tokens_removed = 50 and other_student_code = 'ZZC-3';
  r := r || format(E'\n%s  …student 1''s entry: 50 removed, moved to ZZC-3', case when v_n = 1 then 'PASS' else 'FAIL' end);
  reset role;
  select count(*) into v_n from public.balance_changes where student_id in (v_s1, v_s3) and reason = 'card_moved';
  r := r || format(E'\n%s  …2 balance log entries ''card_moved'' (%s)', case when v_n = 2 then 'PASS' else 'FAIL' end, v_n);
  perform set_config('role', 'authenticated', true);

  -- 9. Replace a lost card: old one blocked, balance 0, amount returned.
  v_res := public.replace_card(v_s2, c4, 'lost');
  select balance into v_bal from public.students where id = v_s2;
  r := r || format(E'\n%s  replace: ok, 100 removed, balance 0 (%s)', case when (v_res->>'ok')::boolean and (v_res->>'tokens_removed')::numeric = 100 and v_bal = 0 then 'PASS' else 'FAIL' end, v_res);
  select count(*) into v_n from public.student_cards where card_uid = c2 and status = 'blocked' and blocked_reason = 'lost';
  r := r || format(E'\n%s  …old card blocked', case when v_n = 1 then 'PASS' else 'FAIL' end);
  select count(*) into v_n from public.student_cards where card_uid = c4 and student_id = v_s2 and status = 'active';
  r := r || format(E'\n%s  …new card active on the student', case when v_n = 1 then 'PASS' else 'FAIL' end);
  select count(*) into v_n from public.card_token_resets where student_id = v_s2 and reason = 'card_replaced' and old_card_uid = c2 and card_uid = c4;
  r := r || format(E'\n%s  …reset entry with both cards', case when v_n = 1 then 'PASS' else 'FAIL' end);
  v_res := public.lookup_card(c2);
  r := r || format(E'\n%s  lookup blocked card: blocked', case when v_res->>'status' = 'blocked' then 'PASS' else 'FAIL' end);
  v_res := public.replace_card(v_s3, c4, 'lost');
  r := r || format(E'\n%s  replace with a card in use: card_in_use', case when v_res->>'error' = 'card_in_use' then 'PASS' else 'FAIL' end);
  v_res := public.replace_card(v_s3, c3, 'stolen');
  r := r || format(E'\n%s  replace reason must be lost/damaged', case when v_res->>'error' = 'invalid_reason' then 'PASS' else 'FAIL' end);

  -- 10. A blocked card can never be given again.
  v_res := public.assign_card(v_s1, c2);
  r := r || format(E'\n%s  give blocked card: card_blocked', case when v_res->>'error' = 'card_blocked' then 'PASS' else 'FAIL' end);
  v_res := public.create_student_with_card('zzc-9', 'Card Student 9', c2, v_par);
  r := r || format(E'\n%s  new student with blocked card: card_blocked', case when v_res->>'error' = 'card_blocked' then 'PASS' else 'FAIL' end);
  v_res := public.replace_card(v_s3, c2, 'lost');
  r := r || format(E'\n%s  replace with blocked card: card_blocked', case when v_res->>'error' = 'card_blocked' then 'PASS' else 'FAIL' end);

  -- 10b. Recharge only with the student's own active card (correction list items 2–3).
  --      Student 2 now has card 4 (card 2 blocked), balance 0; student 1 has no card.
  v_res := to_jsonb(public.recharge_student_by_card(v_s2, 'aa:00:00:04', 100));
  select balance into v_bal from public.students where id = v_s2;
  r := r || format(E'\n%s  recharge with the student''s card: +100 (balance %s)', case when (v_res->>'amount')::int = 100 and v_bal = 100 then 'PASS' else 'FAIL' end, v_bal);
  reset role;
  select count(*) into v_n from (select reason, delta from public.balance_changes
                                  where student_id = v_s2 order by id desc limit 1) last
   where last.reason = 'recharge' and last.delta = 100;
  r := r || format(E'\n%s  …logged as a normal recharge in the balance log', case when v_n = 1 then 'PASS' else 'FAIL' end);
  perform set_config('role', 'authenticated', true);
  foreach f in array array[
    format('select public.recharge_student_by_card(%L, %L, 50)', v_s2, c2),          -- blocked card
    format('select public.recharge_student_by_card(%L, %L, 50)', v_s2, c1),          -- another student's card
    format('select public.recharge_student_by_card(%L, %L, 50)', v_s1, c3),          -- student without a card
    format('select public.recharge_student_by_card(%L, %L, 70)', v_s2, c4),          -- wrong amount
    format('select public.recharge_student_by_card(%L, ''XYZ'', 50)', v_s2)          -- unreadable card
  ] loop
    begin
      execute f;
      r := r || format(E'\nFAIL  card recharge was ALLOWED: %s', f);
    exception when others then
      r := r || format(E'\nPASS  card recharge refused: %s', sqlerrm);
    end;
  end loop;
  select balance into v_bal from public.students where id = v_s2;
  r := r || format(E'\n%s  …and the refused recharges changed nothing (balance %s)', case when v_bal = 100 then 'PASS' else 'FAIL' end, v_bal);

  -- 11. No reset while the student is on a call.
  reset role;  -- apps can't call the old recharge since 2026-12-02 (card only); tests still use it to set up a balance
  perform public.recharge_student('ZZC-3', 100);
  perform set_config('role', 'authenticated', true);
  reset role;
  insert into public.calls (student_id, call_type, status, connected_at)
  values (v_s3, 'audio', 'connected', now()) returning id into v_call;
  perform set_config('role', 'authenticated', true);
  v_res := public.replace_card(v_s3, c5, 'damaged');
  select balance into v_bal from public.students where id = v_s3;
  r := r || format(E'\n%s  replace during a call: student_on_call, balance kept (%s, %s)', case when v_res->>'error' = 'student_on_call' and v_bal = 100 then 'PASS' else 'FAIL' end, v_res->>'error', v_bal);
  v_res := public.assign_card(v_s1, c1, null, true);
  select balance into v_bal from public.students where id = v_s3;
  r := r || format(E'\n%s  move a card away from a student on a call: student_on_call (%s)', case when v_res->>'error' = 'student_on_call' and v_bal = 100 then 'PASS' else 'FAIL' end, v_res->>'error');
  reset role;
  update public.calls set status = 'ended', ended_at = now() where id = v_call;
  perform set_config('role', 'authenticated', true);

  -- ---------------------------------------------------------------- zone B
  perform set_config('request.jwt.claims', json_build_object('sub', v_zb, 'role', 'authenticated')::text, true);
  v_res := public.lookup_card(c1);
  r := r || format(E'\n%s  other zone''s card: other_zone and no name (%s)', case when v_res->>'status' = 'other_zone' and not (v_res ? 'name') and not (v_res ? 'student_id') then 'PASS' else 'FAIL' end, v_res);
  v_res := public.create_student_with_card('zzc-b1', 'Card Student B1', c1, v_par, null, true);
  r := r || format(E'\n%s  zone B can''t take zone A''s card: other_zone', case when v_res->>'error' = 'other_zone' and not (v_res ? 'name') then 'PASS' else 'FAIL' end);
  v_res := public.preview_card_change(v_s3, c3, 'give');
  r := r || format(E'\n%s  zone B can''t act on zone A''s student: student_not_found', case when v_res->>'error' = 'student_not_found' then 'PASS' else 'FAIL' end);
  select count(*) into v_n from public.student_cards where zone_id = v_za;
  r := r || format(E'\n%s  zone B can''t read zone A''s card rows', case when v_n = 0 then 'PASS' else 'FAIL' end);
  begin
    perform public.recharge_student_by_card(v_s2, c4, 50);
    r := r || E'\nFAIL  zone B recharged zone A''s student with their card';
  exception when others then
    r := r || format(E'\nPASS  zone B can''t recharge zone A''s student (%s)', sqlerrm);
  end;
  v_sb := (public.create_student('zzc-b1', 'Card Student B1')).id;

  -- ---------------------------------------------------------------- super user
  if v_super is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated')::text, true);
    v_res := public.lookup_card(c1);
    r := r || format(E'\n%s  super user sees any zone''s card details', case when v_res->>'status' = 'assigned' and v_res->>'student_code' = 'ZZC-3' then 'PASS' else 'FAIL' end);
  end if;

  -- 12. Deleting a student frees their card for reuse.
  perform set_config('request.jwt.claims', json_build_object('sub', v_za, 'role', 'authenticated')::text, true);
  perform public.delete_student(v_s3);
  v_res := public.lookup_card(c1);
  r := r || format(E'\n%s  deleted student''s card is free: unassigned', case when v_res->>'status' = 'unassigned' then 'PASS' else 'FAIL' end);
  perform set_config('request.jwt.claims', json_build_object('sub', v_zb, 'role', 'authenticated')::text, true);
  v_res := public.assign_card(v_sb, c1, v_par);
  select count(*) into v_n from public.card_token_resets where student_id = v_sb;
  r := r || format(E'\n%s  freed card given in another zone, no reset (%s)', case when (v_res->>'ok')::boolean and v_n = 0 then 'PASS' else 'FAIL' end, v_res->>'error');

  -- 12a. Card history (card_events, written by the database itself).
  reset role;
  select string_agg(event || ':' || coalesce(student_code, '') || coalesce('<' || other_student_code, ''), ',' order by id)
    into f from public.card_events where card_uid = c1;
  r := r || format(E'\n%s  card 1 history: given, moved, freed, given (%s)',
    case when f = 'given:ZZC-1,moved:ZZC-3<ZZC-1,freed:ZZC-3,given:ZZC-B1' then 'PASS' else 'FAIL' end, f);
  select string_agg(event || coalesce(':' || reason, ''), ',' order by id) into f from public.card_events where card_uid = c2;
  r := r || format(E'\n%s  card 2 history: given, blocked:lost (%s)',
    case when f = 'given,blocked:lost' then 'PASS' else 'FAIL' end, f);
  select count(*) into v_n from public.card_events where card_uid = c4 and event = 'given' and student_id = v_s2;
  r := r || format(E'\n%s  replacement card 4 shows as given to student 2', case when v_n = 1 then 'PASS' else 'FAIL' end);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_za, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.card_events where card_uid = c1;
  r := r || format(E'\n%s  zone A sees the card 1 events of its students (%s)', case when v_n = 3 then 'PASS' else 'FAIL' end, v_n);

  -- 12b. A 7-byte card is stored and found (zone A).
  perform set_config('request.jwt.claims', json_build_object('sub', v_za, 'role', 'authenticated')::text, true);
  v_res := public.create_student_with_card('zzc-7', 'Card Student Seven', '04:a1:b2:c3:d4:e5:f6', v_par);
  r := r || format(E'\n%s  7-byte card stored as 04A1B2C3D4E5F6 (%s)', case when (v_res->>'ok')::boolean and v_res->>'card_uid' = '04A1B2C3D4E5F6' then 'PASS' else 'FAIL' end, v_res->>'error');
  v_res := public.lookup_card('04a1b2c3d4e5f6');
  r := r || format(E'\n%s  7-byte card found by lookup', case when v_res->>'status' = 'assigned' and v_res->>'student_code' = 'ZZC-7' then 'PASS' else 'FAIL' end);

  -- 12c. Two phones give the same NEW card at the same moment: both checks saw "free";
  -- the first save is in (simulated by a direct insert), so the second must stop with card_in_use.
  reset role;
  select * into v_staff from public.staff where id = v_za;
  -- first phone: card 6 → student 1 (who has no card since the move); second phone: → student 8
  insert into public.student_cards (card_uid, student_id, zone_id, assigned_by, assigned_at)
  values (c6, v_s1, v_za, v_za, now());
  insert into public.students (student_code, full_name, zone_id) values ('ZZC-8', 'Card Student Eight', v_za)
  returning id into v_sb;
  begin
    perform public.card_link_checked(v_staff, c6, v_sb, null);
    r := r || E'\nFAIL  second phone took a card that was just given to someone else';
  exception when others then
    v_res := public.card_error_from(sqlerrm);
    r := r || format(E'\n%s  second phone gets card_in_use (%s)', case when v_res->>'error' = 'card_in_use' then 'PASS' else 'FAIL' end, v_res->>'error');
  end;
  select count(*) into v_n from public.student_cards where card_uid = c6 and student_id = v_s1;
  r := r || format(E'\n%s  …the first student keeps the card', case when v_n = 1 then 'PASS' else 'FAIL' end);
  perform set_config('role', 'authenticated', true);

  -- 13. Student import: good rows added, bad rows marked, nothing stops.
  -- First, still logged in as zone B: the trigger refuses every row.
  reset role;
  insert into public.student_import (zone, student_id, name) values ('ZZCARD-B', 'ZZC-Z1', 'Zone Import');
  select count(*) into v_n from public.student_import
   where student_id = 'ZZC-Z1' and import_status = 'error' and import_error like '%Only super users%';
  r := r || format(E'\n%s  import as a zone login: refused', case when v_n = 1 then 'PASS' else 'FAIL' end);
  -- Then like the Supabase dashboard: no app login at all.
  perform set_config('request.jwt.claims', '{}', true);
  insert into public.student_import (zone, student_id, name) values
    ('ZZCARD-A', 'zzc-i1', 'Import One'),
    ('ZZCARD-A', 'ZZC-I1', 'Import One Again'),
    ('NOPE-99',  'ZZC-I2', 'Import Two'),
    ('zzcard-b', 'ZZC-1',  'Already Used'),
    ('ZZCARD-A', 'ZZC-I4', ''),
    ('ZZCARD-B', 'ZZC-I3', 'Import Three');
  select count(*) into v_n from public.student_import where student_id in ('ZZC-I1', 'ZZC-I3') and import_status = 'added';
  r := r || format(E'\n%s  import: the 2 good rows were added (%s)', case when v_n = 2 then 'PASS' else 'FAIL' end, v_n);
  select count(*) into v_n from public.student_import where name = 'Import One Again' and import_status = 'error' and import_error like '%more than once%';
  r := r || format(E'\n%s  import: duplicate ID in the file → error', case when v_n = 1 then 'PASS' else 'FAIL' end);
  select count(*) into v_n from public.student_import where student_id = 'ZZC-I2' and import_status = 'error' and import_error like '%not found%';
  r := r || format(E'\n%s  import: unknown campus → error', case when v_n = 1 then 'PASS' else 'FAIL' end);
  select count(*) into v_n from public.student_import where name = 'Already Used' and import_status = 'error' and import_error like '%already used%';
  r := r || format(E'\n%s  import: ID already used → error', case when v_n = 1 then 'PASS' else 'FAIL' end);
  select count(*) into v_n from public.student_import where student_id = 'ZZC-I4' and import_status = 'error' and import_error like '%Name%';
  r := r || format(E'\n%s  import: missing name → error', case when v_n = 1 then 'PASS' else 'FAIL' end);
  select count(*) into v_n from public.students s
   where s.student_code in ('ZZC-I1', 'ZZC-I3') and s.deleted_at is null and s.balance = 0
     and ((s.student_code = 'ZZC-I1' and s.zone_id = v_za) or (s.student_code = 'ZZC-I3' and s.zone_id = v_zb))
     and not exists (select 1 from public.student_cards c where c.student_id = s.id)
     and not exists (select 1 from public.student_contacts c where c.student_id = s.id);
  r := r || format(E'\n%s  import: students in the right campus, 0 tokens, no card, no parents', case when v_n = 2 then 'PASS' else 'FAIL' end);

  -- 14. The balance audit stays clean.
  select count(*) into v_n from public.balance_mismatches() where student_code like 'ZZC-%';
  r := r || format(E'\n%s  balance check: no mismatches for test students (%s)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);
  select count(*) into v_n from public.balance_changes b join public.students s on s.id = b.student_id
   where s.student_code like 'ZZC-%' and b.reason = 'unexplained';
  r := r || format(E'\n%s  balance log: no unexplained changes (%s)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);

  -- Short summary first (the CLI cuts long results), then only the failures.
  raise exception 'TEST RESULT: % passed, % failed%',
    (select count(*) from regexp_matches(r, E'\nPASS', 'g')),
    (select count(*) from regexp_matches(r, E'\nFAIL', 'g')),
    coalesce((select string_agg(l, E'\n') from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'), '');
end $$;
