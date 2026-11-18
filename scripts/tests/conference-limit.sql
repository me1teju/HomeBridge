-- Conference limit: at most 3 family members (+ the student) in a call (2026-11-18).
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/conference-limit.sql
-- Needs: a paired kiosk. Makes its own throwaway student with 5 contacts.
do $$
declare
  r text := '';
  v_kiosk record;
  v_student uuid;
  v_call uuid;
  v_msg text;
  i int;
begin
  select id, auth_user_id into v_kiosk from public.kiosks where auth_user_id is not null and is_enabled order by paired_at desc limit 1;
  update public.calls set status = 'ended', ended_at = now() where kiosk_id = v_kiosk.id and status in ('ringing', 'connected');

  insert into public.students (student_code, full_name) values ('ZZCONF-01', 'Conference Limit Test')
  returning id into v_student;
  for i in 1..5 loop
    insert into public.student_contacts (student_id, slot, contact_name, phone)
    values (v_student, i, 'Contact ' || i, '+9190000000' || lpad(i::text, 2, '0'));
  end loop;

  -- Contacts 1 and 2 in the call, contact 3 ringing.
  insert into public.calls (student_id, kiosk_id, call_type, status, connected_at, livekit_room, is_conference)
  values (v_student, v_kiosk.id, 'video', 'connected', now() - interval '2 minutes', 'hb-test-' || gen_random_uuid(), true)
  returning id into v_call;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, invited_at, meter_started_at, meter_minutes)
  select v_call, slot, phone, 'joined', now() - interval '2 minutes', now() - interval '2 minutes', now() - interval '2 minutes', 2
    from public.student_contacts where student_id = v_student and slot in (1, 2);
  insert into public.call_participants (call_id, contact_slot, phone, outcome, invited_at, is_added)
  select v_call, 3, phone, 'ringing', now() - interval '10 seconds', true
    from public.student_contacts where student_id = v_student and slot = 3;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_kiosk.auth_user_id, 'role', 'authenticated')::text, true);

  -- 1. 2 in the call + 1 ringing = full: a 4th is refused.
  begin
    perform public.kiosk_add_to_call(v_call, 4);
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s full (2 in + 1 ringing), add 4th: %s', case when v_msg like 'A call can have at most 3%' then 'PASS' else 'FAIL' end, v_msg);

  -- 2. Contact 3 missed: there's room again.
  reset role;
  update public.call_participants set outcome = 'missed' where call_id = v_call and contact_slot = 3;
  perform set_config('role', 'authenticated', true);
  begin
    perform public.kiosk_add_to_call(v_call, 4);
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s after a miss, add contact 4: %s', case when v_msg = 'ok' then 'PASS' else 'FAIL' end, v_msg);

  -- 3. Full again (1, 2 in + 4 ringing): re-inviting contact 3 is refused too.
  begin
    perform public.kiosk_add_to_call(v_call, 3);
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s full, re-invite contact 3: %s', case when v_msg like 'A call can have at most 3%' then 'PASS' else 'FAIL' end, v_msg);

  -- 4. Contact 2 leaves: contact 5 can be added.
  reset role;
  update public.call_participants set left_at = now() where call_id = v_call and contact_slot = 2;
  perform set_config('role', 'authenticated', true);
  begin
    perform public.kiosk_add_to_call(v_call, 5);
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s after someone left, add contact 5: %s', case when v_msg = 'ok' then 'PASS' else 'FAIL' end, v_msg);

  reset role;
  raise exception 'TEST RESULT: %', r;
end $$;
