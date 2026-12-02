-- Balance audit: every balance change is logged with the right reason, a change made outside the
-- approved functions is 'unexplained' and shows up in the check, a super user can accept it, and
-- deleting a student records the tokens cleared. Everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/balance-audit.sql
do $$
declare
  r text := '';
  v_zone uuid := gen_random_uuid();
  v_super uuid;
  v_s uuid;
  v_r2 bigint;
  v_fee bigint;
  v_call uuid;
  v_bal numeric;
  v_res json;
  v_reasons text;
  v_n int;
  v_txt text;
begin
  select id into v_super from public.staff
   where role = 'super_user' and is_active and deleted_at is null limit 1;
  insert into auth.users (id, email, aud, role)
  values (v_zone, 'zone-' || v_zone || '@zones.homebridge.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, login_id, is_active)
  values (v_zone, 'Audit Test Zone', 'operator', 'ZZAUD-99', true);
  insert into auth.sessions (id, user_id, created_at, updated_at)
  values (gen_random_uuid(), v_zone, now(), now());
  -- The student is in the test zone (zones can only recharge their own students).
  insert into public.students (student_code, full_name, zone_id) values ('ZZAUD-01', 'Audit Test', v_zone)
  returning id into v_s;

  -- 0. The check starts clean: no student differs (the old differences were recorded at the start).
  select count(*) into v_n from public.balance_mismatches();
  r := r || format(E'\n%s  no differences before the test (%s)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);

  -- 1. The approved functions, as a zone: recharge 200, recharge 50 + undo, add a contact
  --    (free since 2026-12-02: logged in contact_changes, no fee row, balance unchanged).
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_zone, 'role', 'authenticated')::text, true);
  reset role;  -- apps can't call the old recharge since 2026-12-02 (card only); tests still use it to set up a balance
  perform public.recharge_student('ZZAUD-01', 200);
  perform set_config('role', 'authenticated', true);
  reset role;  -- apps can't call the old recharge since 2026-12-02 (card only); tests still use it to set up a balance
  select (public.recharge_student('ZZAUD-01', 50)).id into v_r2;
  perform set_config('role', 'authenticated', true);
  perform public.revert_recharge(v_r2, 'test');
  perform public.set_student_contact(v_s, 1::smallint, 'Test Parent', '+919000000123');
  reset role;
  select balance into v_bal from public.students where id = v_s;
  select count(*) into v_n from public.contact_changes
   where student_id = v_s and action = 'added' and phone = '+919000000123' and staff_id = v_zone;
  r := r || format(E'\n%s  adding a contact is free: logged in contact_changes, balance still 200 (%s)',
    case when v_n = 1 and v_bal = 200 and not exists (select 1 from public.contact_fees where student_id = v_s)
         then 'PASS' else 'FAIL' end, v_bal);

  -- 2. Call billing: a video call connected 61 s ago → 2 minutes charged.
  insert into public.calls (student_id, call_type, status, connected_at)
  values (v_s, 'video', 'connected', now() - interval '61 seconds') returning id into v_call;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, meter_started_at)
  values (v_call, 1, '+919000000123', 'joined', now() - interval '61 seconds', now() - interval '61 seconds');
  perform public.charge_due_minutes(v_call, now());

  select string_agg(reason, ',' order by id) into v_reasons from public.balance_changes where student_id = v_s;
  r := r || format(E'\n%s  reasons logged in order (%s)',
    case when v_reasons = 'recharge,recharge,recharge_undo,call_minute,call_minute'
         then 'PASS' else 'FAIL' end, v_reasons);
  select count(*) into v_n from public.balance_mismatches() where student_id = v_s;
  r := r || format(E'\n%s  approved changes only → balance matches', case when v_n = 0 then 'PASS' else 'FAIL' end);
  select balance into v_bal from public.students where id = v_s;
  r := r || format(E'\n%s  log adds up: every row old+delta=new, last new = balance (%s)',
    case when not exists (select 1 from public.balance_changes where student_id = v_s and old_balance + delta <> new_balance)
          and (select new_balance from public.balance_changes where student_id = v_s order by id desc limit 1) = v_bal
         then 'PASS' else 'FAIL' end, v_bal);

  -- 3. A change by hand (like the Supabase dashboard) → 'unexplained', and the check finds it.
  update public.students set balance = balance + 7 where id = v_s;
  select reason || ' / ' || coalesce(via, '') into v_txt from public.balance_changes where student_id = v_s order by id desc limit 1;
  r := r || format(E'\n%s  hand change logged as unexplained (%s)', case when v_txt like 'unexplained / db user%' then 'PASS' else 'FAIL' end, v_txt);
  select count(*) into v_n from public.balance_mismatches() where student_id = v_s and diff = 7 and last_unexplained_at is not null;
  r := r || format(E'\n%s  check finds a difference of +7', case when v_n = 1 then 'PASS' else 'FAIL' end);

  -- 4. Super user: status shows it; "Check now" stores a check that lists it.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated')::text, true);
  v_res := public.super_balance_status();
  r := r || format(E'\n%s  status: unexplained change listed',
    case when exists (select 1 from json_array_elements(v_res->'recent_unexplained') e where e->>'student_id' = v_s::text)
         then 'PASS' else 'FAIL' end);
  v_res := public.super_run_balance_check();
  r := r || format(E'\n%s  check now: 1 mismatch, ZZAUD-01, diff 7 (%s)',
    case when (v_res#>>'{last_check,mismatches}')::int = 1
          and v_res#>'{last_check,details}'->0->>'student_code' = 'ZZAUD-01'
          and (v_res#>'{last_check,details}'->0->>'diff')::numeric = 7 then 'PASS' else 'FAIL' end,
    v_res#>>'{last_check,mismatches}');

  -- 5. Accept: needs a reason; then the difference is gone and the balance is unchanged.
  begin
    perform public.super_accept_balance_difference(v_s, 'ok');
    r := r || E'\nFAIL  accept without a real reason was ALLOWED';
  exception when others then
    r := r || format(E'\n%s  accept needs a reason', case when sqlerrm like 'Please write a short reason%' then 'PASS' else 'FAIL' end);
  end;
  v_res := public.super_accept_balance_difference(v_s, 'Added by hand in the test');
  reset role;
  select count(*) into v_n from public.balance_mismatches() where student_id = v_s;
  r := r || format(E'\n%s  accepted → matches, balance still %s, check shows 0',
    case when v_n = 0 and (select balance from public.students where id = v_s) = v_bal + 7
          and (v_res#>>'{last_check,mismatches}')::int = 0 then 'PASS' else 'FAIL' end, v_bal + 7);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.super_accept_balance_difference(v_s, 'Again please');
    r := r || E'\nFAIL  accepting twice was ALLOWED';
  exception when others then
    r := r || format(E'\n%s  nothing left to accept', case when sqlerrm like '%already matches%' then 'PASS' else 'FAIL' end);
  end;
  reset role;

  -- 6. Deleting the student records the tokens cleared; still matches.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_zone, 'role', 'authenticated')::text, true);
  perform public.delete_student(v_s);
  reset role;
  select reason || ' ' || delta into v_txt from public.balance_changes where student_id = v_s order by id desc limit 1;
  select count(*) into v_n from public.balance_mismatches() where student_id = v_s;
  r := r || format(E'\n%s  delete recorded as student_deleted −%s (%s), still matches',
    case when v_txt = 'student_deleted ' || (-(v_bal + 7))::text and v_n = 0 then 'PASS' else 'FAIL' end, v_bal + 7, v_txt);

  -- 7. Log rows can't be changed or deleted.
  begin
    update public.balance_changes set delta = 0 where student_id = v_s;
    r := r || E'\nFAIL  log row was CHANGED';
  exception when others then
    r := r || E'\nPASS  log rows can''t be changed';
  end;
  begin
    delete from public.balance_changes where student_id = v_s;
    r := r || E'\nFAIL  log row was DELETED';
  exception when others then
    r := r || E'\nPASS  log rows can''t be deleted';
  end;

  -- 8. Zones and anon can't see or use any of it.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_zone, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.balance_changes;
  r := r || format(E'\n%s  zone reads 0 log rows', case when v_n = 0 then 'PASS' else 'FAIL' end);
  begin
    perform public.super_balance_status();
    r := r || E'\nFAIL  zone saw the status';
  exception when others then
    r := r || E'\nPASS  zone refused';
  end;
  begin
    perform public.balance_check_run('x');
    r := r || E'\nFAIL  zone ran the internal check';
  exception when others then
    r := r || E'\nPASS  internal check not callable';
  end;
  reset role;
  perform set_config('role', 'anon', true);
  begin
    perform public.super_run_balance_check();
    r := r || E'\nFAIL  anon ran the check';
  exception when others then
    r := r || E'\nPASS  anon refused';
  end;
  reset role;

  raise exception 'TEST RESULT: %', r;
end $$;
