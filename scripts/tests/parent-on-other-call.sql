-- Parent on another call (2026-11-24, option B): the parent app tells the server
-- "my phone is on another call" and the kiosk's call status shows it.
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/parent-on-other-call.sql
-- Needs: one paired kiosk. Makes its own throwaway student and parents.
do $$
declare
  r text := '';
  k1 record;
  s1 uuid;
  sess1 uuid;
  v_call uuid;
  v_json json;
  v_flag text;
  pa uuid := '00000000-0000-0000-0000-00000000b301'; -- the parent being rung
  pb uuid := '00000000-0000-0000-0000-00000000b302'; -- another parent (not in this call)
begin
  select id, auth_user_id into k1 from public.kiosks where auth_user_id is not null and is_enabled order by paired_at desc limit 1;
  update public.calls set status = 'ended', ended_at = now() where status in ('ringing', 'connected');
  update public.kiosk_sessions set ended_at = now() where ended_at is null;

  insert into public.students (student_code, full_name) values ('ZZOTHER-01', 'Other Call Test') returning id into s1;
  update public.students set balance = 100 where id = s1;
  insert into public.student_contacts (student_id, slot, contact_name, phone) values
    (s1, 1, 'Mom', '+919000000301');
  insert into public.kiosk_sessions (kiosk_id, student_id) values (k1.id, s1) returning id into sess1;
  insert into auth.users (id, email, aud, role) values
    (pa, 'zz-other-a@example.invalid', 'authenticated', 'authenticated'),
    (pb, 'zz-other-b@example.invalid', 'authenticated', 'authenticated');
  insert into public.parents (id, phone, email, full_name) values
    (pa, '+919000000301', 'zz-other-a@example.invalid', 'Mom'),
    (pb, '+919000000302', 'zz-other-b@example.invalid', 'Someone else');

  -- Kiosk calls Mom.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  v_json := public.kiosk_start_call(sess1, 1, 'video');
  v_call := (v_json ->> 'call_id')::uuid;

  -- 1. Nobody said anything yet: not on another call.
  v_flag := public.kiosk_call_status(v_call) -> 'participants' -> 0 ->> 'on_other_call';
  r := r || format(E'\n%s ringing, no report: on_other_call=%s', case when v_flag = 'false' then 'PASS' else 'FAIL' end, v_flag);

  -- 2. Another parent (not rung for this call) reports: nothing changes.
  perform set_config('request.jwt.claims', json_build_object('sub', pb, 'role', 'authenticated')::text, true);
  perform public.parent_on_other_call(v_call);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  v_flag := public.kiosk_call_status(v_call) -> 'participants' -> 0 ->> 'on_other_call';
  r := r || format(E'\n%s someone else reports: on_other_call=%s', case when v_flag = 'false' then 'PASS' else 'FAIL' end, v_flag);

  -- 3. Mom's phone reports it's on another call: the kiosk sees it, still ringing.
  perform set_config('request.jwt.claims', json_build_object('sub', pa, 'role', 'authenticated')::text, true);
  perform public.parent_on_other_call(v_call);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  v_json := public.kiosk_call_status(v_call);
  v_flag := v_json -> 'participants' -> 0 ->> 'on_other_call';
  r := r || format(E'\n%s Mom reports: on_other_call=%s, state=%s, status=%s',
    case when v_flag = 'true' and v_json -> 'participants' -> 0 ->> 'state' = 'ringing' and v_json ->> 'status' = 'ringing' then 'PASS' else 'FAIL' end,
    v_flag, v_json -> 'participants' -> 0 ->> 'state', v_json ->> 'status');

  -- 4. A new ring for Mom (re-invite: invited_at later): starts clean.
  reset role;
  update public.call_participants set invited_at = now() + interval '1 second' where call_id = v_call;
  perform set_config('role', 'authenticated', true);
  v_flag := public.kiosk_call_status(v_call) -> 'participants' -> 0 ->> 'on_other_call';
  r := r || format(E'\n%s new ring starts clean: on_other_call=%s', case when v_flag = 'false' then 'PASS' else 'FAIL' end, v_flag);

  -- 5. Mom declines after reporting: no longer "on another call ringing".
  reset role;
  update public.call_participants set busy_elsewhere_at = now() + interval '2 seconds' where call_id = v_call;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', pa, 'role', 'authenticated')::text, true);
  perform public.parent_decline_call(v_call);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  v_json := public.kiosk_call_status(v_call);
  v_flag := v_json -> 'participants' -> 0 ->> 'on_other_call';
  r := r || format(E'\n%s declined: on_other_call=%s, end_reason=%s',
    case when v_flag = 'false' and v_json ->> 'end_reason' = 'declined' then 'PASS' else 'FAIL' end, v_flag, v_json ->> 'end_reason');

  -- 6. Nothing was charged.
  r := r || format(E'\n%s tokens charged: %s', case when (v_json ->> 'tokens_charged')::numeric = 0 then 'PASS' else 'FAIL' end, v_json ->> 'tokens_charged');

  reset role;
  raise exception 'TEST RESULT: %', r;
end $$;
