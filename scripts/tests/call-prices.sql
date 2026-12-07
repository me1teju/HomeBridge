-- Call prices set by super users (migration 20261207103148, owner 2026-12-07).
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/call-prices.sql
-- Needs: one paired, enabled kiosk and one active super user. Makes its own throwaway student.
do $$
declare
  r      text := '';
  k1     record;
  v_super uuid;
  s1     uuid;
  sess1  uuid;
  v_json json;
  v_call uuid;
  v_call2 uuid;
  v_n    numeric;
  v_m    numeric;
  v_ok   boolean;
  v_msg  text;
  v_status text;
  su     text;
  kc     text;
begin
  select id, auth_user_id into k1 from public.kiosks where auth_user_id is not null and is_enabled order by paired_at desc limit 1;
  select id into v_super from public.staff where role = 'super_user' and is_active and deleted_at is null limit 1;
  update public.calls set status = 'ended', ended_at = now() where status in ('ringing', 'connected');
  update public.kiosk_sessions set ended_at = now() where ended_at is null;
  insert into public.students (student_code, full_name) values ('ZZPRICE-01', 'Price Test') returning id into s1;
  update public.students set balance = 100 where id = s1;
  insert into public.student_contacts (student_id, slot, contact_name, phone) values
    (s1, 1, 'Price Dad', '+919000000301'), (s1, 2, 'Price Mum', '+919000000302');
  insert into public.kiosk_sessions (kiosk_id, student_id) values (k1.id, s1) returning id into sess1;
  su := json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text;
  kc := json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text;

  -- 0. Starting values are today's prices.
  r := r || format(E'\n%s  starting prices video %s, audio %s',
    case when public.call_rate('video') = 2.5 and public.call_rate('audio') = 2 then 'PASS' else 'FAIL' end,
    public.call_rate('video'), public.call_rate('audio'));

  -- 1. Bad prices are refused; only super users may change them.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', su, true);
  begin perform public.super_set_call_prices(2.55, 2, false); v_msg := 'ALLOWED'; exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  2.55 refused (%s)', case when v_msg like 'Prices can have at most one decimal%' then 'PASS' else 'FAIL' end, v_msg);
  begin perform public.super_set_call_prices(-1, 2, false); v_msg := 'ALLOWED'; exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  -1 refused (%s)', case when v_msg like 'A price must be between%' then 'PASS' else 'FAIL' end, v_msg);
  begin perform public.super_set_call_prices(2.5, 101, false); v_msg := 'ALLOWED'; exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  101 refused (%s)', case when v_msg like 'A price must be between%' then 'PASS' else 'FAIL' end, v_msg);
  perform set_config('request.jwt.claims', kc, true);
  begin perform public.super_set_call_prices(1, 1, false); v_msg := 'ALLOWED'; exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  kiosk can''t change prices (%s)', case when v_msg like 'Only super users%' then 'PASS' else 'FAIL' end, v_msg);
  begin select count(*) into v_n from public.token_settings; v_msg := v_n::text || ' rows'; exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  kiosk can''t read the settings (%s)', case when v_msg = '0 rows' or v_msg like 'permission denied%' then 'PASS' else 'FAIL' end, v_msg);

  -- 2. New prices: logged, and the kiosk sees them.
  perform set_config('request.jwt.claims', su, true);
  perform public.super_set_call_prices(3.5, 1.5, false);
  reset role;
  select count(*) into v_n from public.token_setting_changes
   where staff_id = v_super and ((setting = 'video_rate' and old_value = '2.5' and new_value = '3.5')
                              or (setting = 'audio_rate' and old_value = '2' and new_value = '1.5'));
  r := r || format(E'\n%s  2 changes logged (%s)', case when v_n = 2 then 'PASS' else 'FAIL' end, v_n);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', kc, true);
  v_json := public.kiosk_session_view(sess1);
  r := r || format(E'\n%s  kiosk sees the new prices (%s)',
    case when (v_json->'prices'->>'video')::numeric = 3.5 and (v_json->'prices'->>'audio')::numeric = 1.5
              and not (v_json->'prices'->>'free')::boolean then 'PASS' else 'FAIL' end, v_json->'prices');

  -- 3. The price is LOCKED at call start: video at 3.5, then the price changes to 10.
  v_json := public.kiosk_start_call(sess1, 1, 'video');
  v_call := (v_json->>'call_id')::uuid;
  perform set_config('request.jwt.claims', su, true);
  perform public.super_set_call_prices(10, 1.5, false);
  reset role;
  update public.calls set status = 'connected', connected_at = now() - interval '90 seconds' where id = v_call;
  update public.call_participants set outcome = 'joined', joined_at = now() - interval '90 seconds',
         meter_started_at = now() - interval '90 seconds' where call_id = v_call;
  perform public.charge_due_minutes(v_call, now());
  select tokens_charged into v_n from public.calls where id = v_call;
  select balance into v_m from public.students where id = s1;
  r := r || format(E'\n%s  call started at 3.5 still costs 3.5 after the change: 2 min = %s, balance %s',
    case when v_n = 7 and v_m = 93 then 'PASS' else 'FAIL' end, v_n, v_m);

  -- 4. A family member added later pays the call's locked price too (conference).
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, meter_started_at, is_added)
  values (v_call, 2, '+919000000302', 'joined', now() - interval '30 seconds', now() - interval '30 seconds', true);
  perform public.charge_due_minutes(v_call, now());
  select tokens_charged into v_n from public.calls where id = v_call;
  r := r || format(E'\n%s  added family member: 1 min at the locked 3.5 (total %s)', case when v_n = 10.5 then 'PASS' else 'FAIL' end, v_n);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', kc, true);
  v_json := public.kiosk_call_status(v_call);
  r := r || format(E'\n%s  kiosk call screen: base 3.5, now 7 a minute (%s / %s)',
    case when (v_json->>'base_rate')::numeric = 3.5 and (v_json->>'rate')::numeric = 7 then 'PASS' else 'FAIL' end,
    v_json->>'base_rate', v_json->>'rate');
  reset role;
  update public.calls set status = 'ended', ended_at = now() where id = v_call;

  -- 5. Free calls switch: a student with 0 tokens can call; minutes counted, nothing taken off.
  update public.students set balance = 0 where id = s1;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', su, true);
  perform public.super_set_call_prices(10, 1.5, true);
  perform set_config('request.jwt.claims', kc, true);
  v_json := public.kiosk_session_view(sess1);
  r := r || format(E'\n%s  kiosk sees free calls (%s)',
    case when (v_json->'prices'->>'free')::boolean and (v_json->'prices'->>'video')::numeric = 0 then 'PASS' else 'FAIL' end, v_json->'prices');
  begin
    v_json := public.kiosk_start_call(sess1, 1, 'video');
    v_call2 := (v_json->>'call_id')::uuid;
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  0 balance can start a free call (%s)', case when v_msg = 'ok' then 'PASS' else 'FAIL' end, v_msg);
  reset role;
  update public.calls set status = 'connected', connected_at = now() - interval '150 seconds' where id = v_call2;
  update public.call_participants set outcome = 'joined', joined_at = now() - interval '150 seconds',
         meter_started_at = now() - interval '150 seconds' where call_id = v_call2;
  v_ok := public.charge_due_minutes(v_call2, now());
  select minutes_charged, tokens_charged into v_n, v_m from public.calls where id = v_call2;
  r := r || format(E'\n%s  free call: 3 minutes counted, %s tokens, charging ok = %s', case when v_n = 3 and v_m = 0 and v_ok then 'PASS' else 'FAIL' end, v_m, v_ok);
  select count(*) into v_n from public.call_charges where call_id = v_call2;
  select balance into v_m from public.students where id = s1;
  r := r || format(E'\n%s  no charge rows (%s), balance still 0 (%s)', case when v_n = 0 and v_m = 0 then 'PASS' else 'FAIL' end, v_n, v_m);
  perform public.bill_all_calls();
  select status into v_status from public.calls where id = v_call2;
  r := r || format(E'\n%s  billing job keeps the free call going (%s)', case when v_status = 'connected' then 'PASS' else 'FAIL' end, v_status);

  -- 6. Switching free calls OFF doesn't make the running free call paid (locked at 0).
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', su, true);
  perform public.super_set_call_prices(10, 1.5, false);
  reset role;
  update public.call_participants set meter_started_at = now() - interval '210 seconds' where call_id = v_call2;
  v_ok := public.charge_due_minutes(v_call2, now());
  select minutes_charged, tokens_charged into v_n, v_m from public.calls where id = v_call2;
  r := r || format(E'\n%s  running free call stays free after the switch (%s min, %s tokens, ok %s)',
    case when v_n = 4 and v_m = 0 and v_ok then 'PASS' else 'FAIL' end, v_n, v_m, v_ok);
  update public.calls set status = 'ended', ended_at = now() where id = v_call2;

  -- 7. Paid again: 0 balance can't start a 10-token video call; an audio price of 0 is free.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', kc, true);
  begin perform public.kiosk_start_call(sess1, 1, 'video'); v_msg := 'ALLOWED'; exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  paid again: 0 balance refused (%s)', case when v_msg like 'Not enough tokens%' then 'PASS' else 'FAIL' end, v_msg);
  perform set_config('request.jwt.claims', su, true);
  perform public.super_set_call_prices(10, 0, false);
  perform set_config('request.jwt.claims', kc, true);
  begin
    v_json := public.kiosk_start_call(sess1, 2, 'audio');
    v_msg := 'ok rate ' || (v_json->>'rate');
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  audio price 0: free audio call with 0 balance (%s)', case when v_msg = 'ok rate 0.0' or v_msg = 'ok rate 0' then 'PASS' else 'FAIL' end, v_msg);
  reset role;

  -- 8. A call from before this change (no locked price) uses the current price.
  update public.calls set status = 'ended', ended_at = now() where status in ('ringing', 'connected') and student_id = s1;
  update public.students set balance = 50 where id = s1;
  insert into public.calls (student_id, call_type, status, connected_at)
  values (s1, 'video', 'connected', now() - interval '30 seconds') returning id into v_call;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, meter_started_at)
  values (v_call, 1, '+919000000301', 'joined', now() - interval '30 seconds', now() - interval '30 seconds');
  perform public.charge_due_minutes(v_call, now());
  select tokens_charged into v_n from public.calls where id = v_call;
  r := r || format(E'\n%s  old call without a locked price: current 10 (%s)', case when v_n = 10 then 'PASS' else 'FAIL' end, v_n);

  -- 9. Balance log: the 4 paid minutes are logged as call minutes (free minutes change nothing).
  select count(*) into v_n from public.balance_changes where student_id = s1 and reason = 'call_minute';
  r := r || format(E'
%s  balance log: 4 paid minutes logged as call_minute (%s)', case when v_n = 4 then 'PASS' else 'FAIL' end, v_n);

  raise exception 'TEST RESULT: % PASS, % FAIL%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    coalesce(E'\n' || (select string_agg(l, E'\n') from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'), '');
end;
$$;
