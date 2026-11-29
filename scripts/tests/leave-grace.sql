-- 15-second grace when someone drops out of a call, and no login at another kiosk
-- during a call (2026-11-19, owner's requests after the phone test run).
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/leave-grace.sql
-- Needs: two paired kiosks. Makes its own throwaway students.
-- Time is simulated by moving timestamps back (like billing.sql).
do $$
declare
  r text := '';
  k1 record;
  k2 record;
  s1 uuid;
  sess1 uuid;
  v_call uuid;
  v_room text;
  v_msg text;
  v_rec record;
  v_bal numeric;
begin
  select id, auth_user_id into k1 from public.kiosks where auth_user_id is not null and is_enabled order by paired_at desc limit 1;
  select id, auth_user_id into k2 from public.kiosks where auth_user_id is not null and is_enabled and id <> k1.id order by paired_at desc limit 1;
  update public.calls set status = 'ended', ended_at = now() where status in ('ringing', 'connected');
  update public.kiosk_sessions set ended_at = now() where ended_at is null;

  -- Students can log in only at kiosks of their own zone: put both kiosks and the
  -- student in one zone for this test (rolled back like everything else).
  update public.kiosks
     set operator_id = (select id from public.staff where role = 'operator' and deleted_at is null
                         order by login_id limit 1)
   where id in (k1.id, k2.id);
  insert into public.students (student_code, full_name, zone_id)
  values ('ZZGRACE-01', 'Grace Test', (select operator_id from public.kiosks where id = k1.id))
  returning id into s1;
  update public.students set balance = 100 where id = s1;
  insert into public.student_contacts (student_id, slot, contact_name, phone) values
    (s1, 1, 'Parent A', '+919000000201'),
    (s1, 2, 'Parent B', '+919000000202');
  insert into public.kiosk_sessions (kiosk_id, student_id) values (k1.id, s1) returning id into sess1;

  -- A video call at kiosk 1; parent A joins (connection sid PA_1).
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  v_call := (public.kiosk_start_call(sess1, 1, 'video') ->> 'call_id')::uuid;
  reset role;
  select livekit_room into v_room from public.calls where id = v_call;
  perform public.call_kiosk_joined(v_room, 'KI_1');
  perform public.call_parent_joined(v_room, 1, 'PA_1');

  -- 1. Kiosk drops out (full reconnect) and is back 5 s later: call goes on.
  perform public.call_participant_left(v_room, null, 'KI_1');
  update public.calls set kiosk_left_at = now() - interval '5 seconds' where id = v_call;
  perform public.bill_all_calls();
  perform public.call_kiosk_joined(v_room, 'KI_2');
  perform public.bill_all_calls();
  select status, kiosk_left_at into v_rec from public.calls where id = v_call;
  r := r || format(E'\n%s kiosk back within grace: %s, left_at %s', case when v_rec.status = 'connected' and v_rec.kiosk_left_at is null then 'PASS' else 'FAIL' end, v_rec.status, coalesce(v_rec.kiosk_left_at::text, '-'));

  -- 2. A late "left" of the kiosk's OLD connection is ignored.
  perform public.call_participant_left(v_room, null, 'KI_1');
  select kiosk_left_at into v_rec from public.calls where id = v_call;
  r := r || format(E'\n%s late left of old kiosk connection ignored: %s', case when v_rec.kiosk_left_at is null then 'PASS' else 'FAIL' end, coalesce(v_rec.kiosk_left_at::text, '-'));

  -- 3. Parent A drops 10 s ago and comes back: still in, same meter (no new minute 1).
  perform public.call_participant_left(v_room, 1, 'PA_1');
  update public.call_participants set left_pending_at = now() - interval '10 seconds' where call_id = v_call and contact_slot = 1;
  perform public.bill_all_calls();
  perform public.call_parent_joined(v_room, 1, 'PA_2');
  select cp.left_at, cp.left_pending_at, c.status, c.minutes_charged into v_rec
    from public.call_participants cp join public.calls c on c.id = cp.call_id where cp.call_id = v_call and cp.contact_slot = 1;
  r := r || format(E'\n%s parent back within grace: %s, minutes %s', case when v_rec.status = 'connected' and v_rec.left_at is null and v_rec.left_pending_at is null and v_rec.minutes_charged = 1 then 'PASS' else 'FAIL' end, v_rec.status, v_rec.minutes_charged);

  -- 4. Parent A drops for good: no new minute starts during the grace; after 15 s the call ends
  --    at the moment they left. Call 2 min 30 s old, parent left at 1:50 → 2 minutes charged.
  update public.calls set connected_at = connected_at - interval '150 seconds' where id = v_call;
  update public.call_participants set meter_started_at = meter_started_at - interval '150 seconds',
         joined_at = joined_at - interval '150 seconds' where call_id = v_call;
  update public.call_participants set left_pending_at = now() - interval '40 seconds' where call_id = v_call and contact_slot = 1;
  perform public.bill_all_calls();
  select c.status, c.end_reason, c.minutes_charged, round(extract(epoch from c.ended_at - c.connected_at)) secs into v_rec
    from public.calls c where c.id = v_call;
  r := r || format(E'\n%s parent gone after grace: %s %s, %s min, talk %s s', case when v_rec.status = 'ended' and v_rec.end_reason = 'parent_left' and v_rec.minutes_charged = 2 and v_rec.secs between 108 and 112 then 'PASS' else 'FAIL' end, v_rec.status, v_rec.end_reason, v_rec.minutes_charged, v_rec.secs);

  -- 5. New call; kiosk drops and doesn't come back: ends 'hung_up' after the grace, not before.
  perform set_config('role', 'authenticated', true);
  v_call := (public.kiosk_start_call(sess1, 1, 'audio') ->> 'call_id')::uuid;
  reset role;
  select livekit_room into v_room from public.calls where id = v_call;
  perform public.call_kiosk_joined(v_room, 'KI_3');
  perform public.call_parent_joined(v_room, 1, 'PA_3');
  perform public.call_participant_left(v_room, null, 'KI_3');
  perform public.bill_all_calls();
  select status into v_rec from public.calls where id = v_call;
  r := r || format(E'\n%s kiosk just left: still %s', case when v_rec.status = 'connected' then 'PASS' else 'FAIL' end, v_rec.status);
  update public.calls set kiosk_left_at = now() - interval '16 seconds' where id = v_call;
  perform public.bill_all_calls();
  select status, end_reason into v_rec from public.calls where id = v_call;
  r := r || format(E'\n%s kiosk gone after grace: %s %s', case when v_rec.status = 'ended' and v_rec.end_reason = 'hung_up' then 'PASS' else 'FAIL' end, v_rec.status, v_rec.end_reason);

  -- 6. Parent presses End in the app: out at once (no grace), call ends.
  perform set_config('role', 'authenticated', true);
  v_call := (public.kiosk_start_call(sess1, 1, 'video') ->> 'call_id')::uuid;
  reset role;
  select livekit_room into v_room from public.calls where id = v_call;
  perform public.call_parent_joined(v_room, 1, 'PA_4');
  -- act as parent A (a throwaway parent login)
  insert into auth.users (id, email, aud, role) values ('00000000-0000-0000-0000-00000000a201', 'zz-grace-a@example.invalid', 'authenticated', 'authenticated');
  insert into public.parents (id, phone, email, full_name) values ('00000000-0000-0000-0000-00000000a201', '+919000000201', 'zz-grace-a@example.invalid', 'Parent A');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000a201', 'role', 'authenticated')::text, true);
  perform public.parent_leave_call(v_call);
  reset role;
  select status, end_reason into v_rec from public.calls where id = v_call;
  r := r || format(E'\n%s parent End button: %s %s', case when v_rec.status = 'ended' and v_rec.end_reason = 'parent_left' then 'PASS' else 'FAIL' end, v_rec.status, v_rec.end_reason);

  -- 7. Login at kiosk 2 while a call runs at kiosk 1: refused, call untouched.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  v_call := (public.kiosk_start_call(sess1, 2, 'video') ->> 'call_id')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', k2.auth_user_id, 'role', 'authenticated')::text, true);
  begin
    perform public.kiosk_student_login('ZZGRACE-01');
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  reset role;
  select c.status, s.ended_at into v_rec from public.calls c join public.kiosk_sessions s on s.id = c.session_id where c.id = v_call;
  r := r || format(E'\n%s login elsewhere during call: %s / call %s, session open %s', case when v_msg like 'This ID is in a call at another kiosk%' and v_rec.status = 'ringing' and v_rec.ended_at is null then 'PASS' else 'FAIL' end, v_msg, v_rec.status, v_rec.ended_at is null);

  -- 8. Call over: login at kiosk 2 works and logs kiosk 1 out.
  perform public.end_call(v_call, 'hung_up');
  perform set_config('role', 'authenticated', true);
  begin
    perform public.kiosk_student_login('ZZGRACE-01');
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  reset role;
  select ended_at, end_reason into v_rec from public.kiosk_sessions where id = sess1;
  r := r || format(E'\n%s login elsewhere, no call: %s, kiosk 1 session ended (%s)', case when v_msg = 'ok' and v_rec.ended_at is not null and v_rec.end_reason = 'other_kiosk' then 'PASS' else 'FAIL' end, v_msg, v_rec.end_reason);

  select balance into v_bal from public.students where id = s1;
  r := r || format(E'\nbalance at the end: %s', v_bal);
  raise exception 'TEST RESULT: %', r;
end $$;
