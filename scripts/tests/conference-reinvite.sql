-- Conference re-invite (2026-11-17). Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/conference-reinvite.sql
-- Needs: a paired kiosk and a student with at least 2 contacts that have parent accounts.
do $$
declare
  r text := '';
  v_kiosk record;
  v_student uuid;
  v_p1 uuid; v_p2 uuid;
  v_call uuid;
  v_status json;
  v_state text;
  v_callstatus text;
  v_slot1 int; v_slot2 int;
begin
  select id, auth_user_id into v_kiosk from public.kiosks where auth_user_id is not null and is_enabled order by paired_at desc limit 1;
  -- A student whose contacts 1 and 2 both have parent accounts.
  select sc1.student_id, sc1.slot, sc2.slot, p1.id, p2.id into v_student, v_slot1, v_slot2, v_p1, v_p2
    from public.student_contacts sc1
    join public.student_contacts sc2 on sc2.student_id = sc1.student_id and sc2.slot > sc1.slot
    join public.parents p1 on p1.phone = sc1.phone
    join public.parents p2 on p2.phone = sc2.phone
   limit 1;

  -- A connected conference: parent 1 joined and left, parent 2 is in the call.
  update public.calls set status = 'ended', ended_at = now() where student_id = v_student and status in ('ringing', 'connected');
  insert into public.calls (student_id, kiosk_id, call_type, status, connected_at, livekit_room)
  values (v_student, v_kiosk.id, 'video', 'connected', now() - interval '3 minutes', 'hb-test-' || gen_random_uuid())
  returning id into v_call;
  insert into public.call_participants (call_id, contact_slot, phone, parent_id, outcome, joined_at, left_at, invited_at)
  select v_call, v_slot1, phone, v_p1, 'joined', now() - interval '3 minutes', now() - interval '2 minutes', now() - interval '3 minutes'
    from public.parents where id = v_p1;
  insert into public.call_participants (call_id, contact_slot, phone, parent_id, outcome, joined_at, invited_at)
  select v_call, v_slot2, phone, v_p2, 'joined', now() - interval '150 seconds', now() - interval '150 seconds'
    from public.parents where id = v_p2;

  -- 1. A stray Decline from parent 1 (not being rung) does nothing.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_p1, 'role', 'authenticated')::text, true);
  perform public.parent_decline_call(v_call);
  reset role;
  select status into v_callstatus from public.calls where id = v_call;
  select outcome into v_state from public.call_participants where call_id = v_call and contact_slot = v_slot1;
  r := r || format(E'\n%s  stray decline ignored (call %s, parent 1 still %s)',
    case when v_callstatus = 'connected' and v_state = 'joined' then 'PASS' else 'FAIL' end, v_callstatus, v_state);

  -- 2. Re-invite parent 1 (as the kiosk), parent 1 declines: kiosk sees 'declined', call goes on.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_kiosk.auth_user_id, 'role', 'authenticated')::text, true);
  perform public.kiosk_add_to_call(v_call, v_slot1);
  perform set_config('request.jwt.claims', json_build_object('sub', v_p1, 'role', 'authenticated')::text, true);
  perform public.parent_decline_call(v_call);
  perform set_config('request.jwt.claims', json_build_object('sub', v_kiosk.auth_user_id, 'role', 'authenticated')::text, true);
  v_status := public.kiosk_call_status(v_call);
  reset role;
  select p->>'state' into v_state from json_array_elements(v_status->'participants') p where (p->>'slot')::int = v_slot1;
  r := r || format(E'\n%s  re-invite declined: kiosk sees "%s" (was "left"), call %s',
    case when v_state = 'declined' and v_status->>'status' = 'connected' then 'PASS' else 'FAIL' end, v_state, v_status->>'status');

  -- 3. Re-invite again and let it go unanswered: kiosk sees 'missed'.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_kiosk.auth_user_id, 'role', 'authenticated')::text, true);
  perform public.kiosk_add_to_call(v_call, v_slot1);
  reset role;
  update public.call_participants set outcome = 'missed' where call_id = v_call and contact_slot = v_slot1; -- what the 45 s timer does
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_kiosk.auth_user_id, 'role', 'authenticated')::text, true);
  v_status := public.kiosk_call_status(v_call);
  reset role;
  select p->>'state' into v_state from json_array_elements(v_status->'participants') p where (p->>'slot')::int = v_slot1;
  r := r || format(E'\n%s  re-invite missed: kiosk sees "%s"', case when v_state = 'missed' then 'PASS' else 'FAIL' end, v_state);

  -- 4. Re-invite and this time parent 1 joins: kiosk sees 'in_call'; then leaves: 'left'.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_kiosk.auth_user_id, 'role', 'authenticated')::text, true);
  perform public.kiosk_add_to_call(v_call, v_slot1);
  reset role;
  perform public.call_parent_joined((select livekit_room from public.calls where id = v_call), v_slot1);
  perform set_config('role', 'authenticated', true);
  v_status := public.kiosk_call_status(v_call);
  reset role;
  select p->>'state' into v_state from json_array_elements(v_status->'participants') p where (p->>'slot')::int = v_slot1;
  r := r || format(E'\n%s  re-invite answered: kiosk sees "%s"', case when v_state = 'in_call' then 'PASS' else 'FAIL' end, v_state);
  perform public.call_participant_left((select livekit_room from public.calls where id = v_call), v_slot1);
  -- Since 2026-11-19 a leave counts only after a 15-second grace: pretend it has passed.
  update public.call_participants set left_pending_at = now() - interval '16 seconds'
   where call_id = v_call and contact_slot = v_slot1 and left_pending_at is not null;
  perform public.bill_all_calls();
  perform set_config('role', 'authenticated', true);
  v_status := public.kiosk_call_status(v_call);
  reset role;
  select p->>'state' into v_state from json_array_elements(v_status->'participants') p where (p->>'slot')::int = v_slot1;
  r := r || format(E'\n%s  then left: kiosk sees "%s", call still %s',
    case when v_state = 'left' and v_status->>'status' = 'connected' then 'PASS' else 'FAIL' end, v_state, v_status->>'status');

  raise exception 'TEST RESULT: %', r;
end $$;
