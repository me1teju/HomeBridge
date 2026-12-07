-- Daily recharge limits per campus (migration 20261207085752, owner 2026-12-07).
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/recharge-limits.sql
-- Needs: one active super user. Makes its own throwaway campuses, students and cards.
-- For the test the limits are set to: alert at 300, stop at 500.
do $$
declare
  r       text := '';
  v_za    uuid := gen_random_uuid();
  v_zb    uuid := gen_random_uuid();
  v_super uuid;
  v_s1    uuid;
  v_s2    uuid;
  v_sb    uuid;
  c1      text := 'FE0E0001';
  c2      text := 'FE0E0002';
  cb      text := 'FE0E0003';
  v_res   jsonb;
  v_rid   bigint;
  v_aid   bigint;
  v_n     int;
  v_msg   text;
  za_claims text;
  zb_claims text;
  su_claims text;
begin
  -- ------------------------------------------------------------- setup
  insert into auth.users (id, email, aud, role) values
    (v_za, 'zone-' || v_za || '@zones.homebridge.invalid', 'authenticated', 'authenticated'),
    (v_zb, 'zone-' || v_zb || '@zones.homebridge.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, login_id, is_active) values
    (v_za, 'Limit Campus A', 'operator', 'ZZLIM-A', true),
    (v_zb, 'Limit Campus B', 'operator', 'ZZLIM-B', true);
  insert into public.students (student_code, full_name, zone_id) values ('ZZLIM-1', 'Limit One', v_za) returning id into v_s1;
  insert into public.students (student_code, full_name, zone_id) values ('ZZLIM-2', 'Limit Two', v_za) returning id into v_s2;
  insert into public.students (student_code, full_name, zone_id) values ('ZZLIM-B1', 'Limit B', v_zb) returning id into v_sb;
  insert into public.student_cards (card_uid, student_id, zone_id, assigned_by, assigned_at) values
    (c1, v_s1, v_za, v_za, now()), (c2, v_s2, v_za, v_za, now()), (cb, v_sb, v_zb, v_zb, now());
  update public.recharge_limits set notify_at = 300, stop_at = 500;
  select id into v_super from public.staff where role = 'super_user' and is_active and deleted_at is null limit 1;
  za_claims := json_build_object('sub', v_za, 'role', 'authenticated')::text;
  zb_claims := json_build_object('sub', v_zb, 'role', 'authenticated')::text;
  su_claims := json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text;

  -- ------------------------------------------------------------- campus A
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', za_claims, true);

  -- 1. Below the first limit: recharge works, no alert.
  v_res := public.campus_recharge_by_card(v_s1, c1, 200);
  select count(*) into v_n from public.recharge_limit_alerts where zone_id = v_za;  -- campus sees 0 rows anyway
  r := r || format(E'\n%s  200 recharged (ok = %s)', case when (v_res->>'ok')::boolean and (v_res->'recharge'->>'amount')::int = 200 then 'PASS' else 'FAIL' end, v_res->>'ok');
  r := r || format(E'\n%s  campus can''t read the alerts table (%s rows)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);
  select count(*) into v_n from public.recharge_limits;
  r := r || format(E'\n%s  campus can''t read the limits (%s rows)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);

  -- 2. Reaching 300 → one 'notify' alert; the recharge still goes through.
  v_res := public.campus_recharge_by_card(v_s2, c2, 100);
  reset role;
  select count(*) into v_n from public.recharge_limit_alerts where zone_id = v_za and kind = 'notify' and total_today = 300 and limit_value = 300;
  r := r || format(E'\n%s  total 300 → alert for super users (%s), recharge ok = %s', case when v_n = 1 and (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_n, v_res->>'ok');

  -- 3. Up to exactly 500 is allowed, and no second 'notify'.
  perform set_config('role', 'authenticated', true);
  v_res := public.campus_recharge_by_card(v_s1, c1, 200);
  reset role;
  select count(*) into v_n from public.recharge_limit_alerts where zone_id = v_za and kind = 'notify';
  r := r || format(E'\n%s  total exactly 500 allowed (ok = %s), still 1 alert (%s)', case when (v_res->>'ok')::boolean and v_n = 1 then 'PASS' else 'FAIL' end, v_res->>'ok', v_n);

  -- 4. Above 500: refused WHOLE, answered (not raised), 'stopped' alert saved; balance unchanged.
  perform set_config('role', 'authenticated', true);
  v_res := public.campus_recharge_by_card(v_s1, c1, 50);
  v_res := public.campus_recharge_by_card(v_s2, c2, 200);
  reset role;
  select count(*) into v_n from public.recharge_limit_alerts where zone_id = v_za and kind = 'stopped' and refused_count = 2 and last_refused_amount = 200 and total_today = 500;
  r := r || format(E'\n%s  over 500 refused: ok = %s, one stopped alert with 2 tries (%s)', case when not (v_res->>'ok')::boolean and v_n = 1 then 'PASS' else 'FAIL' end, v_res->>'ok', v_n);
  r := r || format(E'\n      message: %s', v_res->>'message');
  select balance::int into v_n from public.students where id = v_s1;
  r := r || format(E'\n%s  student 1 balance still 400 (%s)', case when v_n = 400 then 'PASS' else 'FAIL' end, v_n);

  -- 5. The old route (old Campus builds) is stopped too, with a raise.
  perform set_config('role', 'authenticated', true);
  begin
    perform public.recharge_student_by_card(v_s1, c1, 50);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  old function refused too (%s)', case when v_msg like 'Your campus has reached today''s recharge limit%' then 'PASS' else 'FAIL' end, v_msg);

  -- 6. Undone recharges don't count: undo a 200 → 300 today → 200 fits again (exactly 500).
  select id into v_rid from public.recharges where staff_id = v_za and amount = 200 order by id desc limit 1;
  perform public.revert_recharge(v_rid, 'test');
  v_res := public.campus_recharge_by_card(v_s2, c2, 200);
  r := r || format(E'\n%s  after an undo the freed 200 can be recharged (ok = %s)', case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_res->>'ok');

  -- 7. A campus can't call the super functions.
  begin
    perform public.super_set_recharge_limits(100000, 200000);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  campus can''t change limits (%s)', case when v_msg <> 'ALLOWED' then 'PASS' else 'FAIL' end, v_msg);
  begin
    reset role;
    select id into v_aid from public.recharge_limit_alerts where zone_id = v_za and kind = 'stopped';
    perform set_config('role', 'authenticated', true);
    perform public.super_unlock_campus_recharges(v_aid);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  campus can''t unlock itself (%s)', case when v_msg <> 'ALLOWED' then 'PASS' else 'FAIL' end, v_msg);

  -- ------------------------------------------------------------- campus B is separate
  perform set_config('request.jwt.claims', zb_claims, true);
  v_res := public.campus_recharge_by_card(v_sb, cb, 200);
  r := r || format(E'\n%s  campus B not affected by A''s limit (ok = %s)', case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_res->>'ok');

  -- ------------------------------------------------------------- super user
  perform set_config('request.jwt.claims', su_claims, true);

  -- 8. Super users are exempt and their recharges don't count for the campus.
  v_res := public.campus_recharge_by_card(v_s1, c1, 200);
  r := r || format(E'\n%s  super user recharges a paused campus''s student (ok = %s)', case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_res->>'ok');
  v_res := public.super_campus_recharge_today(v_za);
  r := r || format(E'\n%s  campus A today = 500, super''s 200 not counted (%s)', case when (v_res->>'total')::int = 500 and v_res->'stopped_alert' is not null then 'PASS' else 'FAIL' end, v_res->>'total');

  -- 9. Open alerts list has A's notify + stopped.
  select count(*) into v_n from public.super_open_recharge_alerts() a where a.zone_id = v_za;
  r := r || format(E'\n%s  super sees 2 open alerts for campus A (%s)', case when v_n = 2 then 'PASS' else 'FAIL' end, v_n);

  -- 10. Bad limits are refused.
  begin
    perform public.super_set_recharge_limits(500, 500);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  alert limit must be below stop limit (%s)', case when v_msg like 'The alert limit must be lower%' then 'PASS' else 'FAIL' end, v_msg);
  begin
    perform public.super_set_recharge_limits(0, 500);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  0 refused (%s)', case when v_msg like 'Enter both limits%' then 'PASS' else 'FAIL' end, v_msg);

  -- 11. Unlock → campus A has no cap for the rest of today; a second unlock says who did it.
  select id into v_aid from public.recharge_limit_alerts where zone_id = v_za and kind = 'stopped';
  perform public.super_unlock_campus_recharges(v_aid);
  begin
    perform public.super_unlock_campus_recharges(v_aid);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  second unlock refused (%s)', case when v_msg like 'Already allowed by %' then 'PASS' else 'FAIL' end, v_msg);
  perform set_config('request.jwt.claims', za_claims, true);
  v_res := public.campus_recharge_by_card(v_s1, c1, 200);
  v_res := public.campus_recharge_by_card(v_s2, c2, 200);
  r := r || format(E'\n%s  after unlock campus A recharges past 500 (ok = %s)', case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_res->>'ok');

  -- 12. Raising the alert limit alerts again when the campus reaches the new value (900 → 1000).
  perform set_config('request.jwt.claims', su_claims, true);
  perform public.super_set_recharge_limits(1000, 2000);
  reset role;
  select count(*) into v_n from public.recharge_limit_changes where new_notify = 1000 and new_stop = 2000 and old_notify = 300 and staff_id = v_super;
  r := r || format(E'\n%s  limit change logged (%s)', case when v_n = 1 then 'PASS' else 'FAIL' end, v_n);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', za_claims, true);
  v_res := public.campus_recharge_by_card(v_s1, c1, 100);
  reset role;
  select count(*) into v_n from public.recharge_limit_alerts where zone_id = v_za and kind = 'notify';
  r := r || format(E'\n%s  raised limit reached → second alert (%s alerts, total %s)', case when v_n = 2 then 'PASS' else 'FAIL' end, v_n, public.campus_recharged_today(v_za));

  -- 13. Dismiss hides an alert.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', su_claims, true);
  select id into v_aid from public.recharge_limit_alerts where zone_id = v_za and kind = 'notify' order by id limit 1;
  perform public.super_dismiss_recharge_alert(v_aid);
  select count(*) into v_n from public.super_open_recharge_alerts() a where a.zone_id = v_za;
  r := r || format(E'\n%s  after unlock + dismiss, 1 open alert left for A (%s)', case when v_n = 1 then 'PASS' else 'FAIL' end, v_n);

  -- 14. Balance log: the recharges count as normal recharges, not "unexplained".
  reset role;
  select count(*) into v_n from public.balance_changes where student_id in (v_s1, v_s2) and reason not in ('recharge', 'recharge_undo');
  r := r || format(E'\n%s  balance log: all changes explained (%s unexplained)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);

  -- Only the count and any FAIL lines: the full text is too long for the error message.
  raise exception 'TEST RESULT: % PASS, % FAIL%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    coalesce(E'\n' || (select string_agg(l, E'\n') from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'), '');
end;
$$;
