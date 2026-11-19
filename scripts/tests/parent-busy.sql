-- Parent busy check (2026-11-19, bug B5 of the phone test run): a parent who is in
-- a call, or being rung, is not rung by another kiosk.
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/parent-busy.sql
-- Needs: two paired kiosks. Makes its own throwaway students.
do $$
declare
  r text := '';
  k1 record;
  k2 record;
  s1 uuid;
  s2 uuid;
  sess1 uuid;
  sess2 uuid;
  v_callA uuid;
  v_callB uuid;
  v_msg text;
  v_json json;
begin
  select id, auth_user_id into k1 from public.kiosks where auth_user_id is not null and is_enabled order by paired_at desc limit 1;
  select id, auth_user_id into k2 from public.kiosks where auth_user_id is not null and is_enabled and id <> k1.id order by paired_at desc limit 1;
  update public.calls set status = 'ended', ended_at = now() where status in ('ringing', 'connected');
  update public.kiosk_sessions set ended_at = now() where ended_at is null;

  -- Two students who both have the parent +919000000101 as contact 1.
  insert into public.students (student_code, full_name) values ('ZZBUSY-01', 'Busy Test One') returning id into s1;
  insert into public.students (student_code, full_name) values ('ZZBUSY-02', 'Busy Test Two') returning id into s2;
  update public.students set balance = 100 where id in (s1, s2);
  insert into public.student_contacts (student_id, slot, contact_name, phone) values
    (s1, 1, 'Shared Parent', '+919000000101'),
    (s2, 1, 'Shared Parent', '+919000000101'),
    (s2, 2, 'Other Parent',  '+919000000102');
  insert into public.kiosk_sessions (kiosk_id, student_id) values (k1.id, s1) returning id into sess1;
  insert into public.kiosk_sessions (kiosk_id, student_id) values (k2.id, s2) returning id into sess2;

  -- Kiosk 1 calls the shared parent.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  v_json := public.kiosk_start_call(sess1, 1, 'video');
  v_callA := (v_json ->> 'call_id')::uuid;

  -- 1. Parent still ringing for kiosk 1: kiosk 2 is refused.
  perform set_config('request.jwt.claims', json_build_object('sub', k2.auth_user_id, 'role', 'authenticated')::text, true);
  begin
    perform public.kiosk_start_call(sess2, 1, 'video');
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s ringing elsewhere, 2nd kiosk calls: %s', case when v_msg like 'Shared Parent is on another call%' then 'PASS' else 'FAIL' end, v_msg);

  -- 2. Parent joined call A: still refused.
  reset role;
  update public.calls set status = 'connected', connected_at = now() where id = v_callA;
  update public.call_participants set outcome = 'joined', joined_at = now() where call_id = v_callA;
  perform set_config('role', 'authenticated', true);
  begin
    perform public.kiosk_start_call(sess2, 1, 'audio');
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s in a call elsewhere, 2nd kiosk calls: %s', case when v_msg like 'Shared Parent is on another call%' then 'PASS' else 'FAIL' end, v_msg);

  -- 3. Kiosk 2 calls another parent (allowed), then tries to add the busy parent: refused.
  begin
    v_json := public.kiosk_start_call(sess2, 2, 'video');
    v_callB := (v_json ->> 'call_id')::uuid;
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s 2nd kiosk calls a free parent: %s', case when v_msg = 'ok' then 'PASS' else 'FAIL' end, v_msg);
  begin
    perform public.kiosk_add_to_call(v_callB, 1);
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s add busy parent to a call: %s', case when v_msg like 'Shared Parent is on another call%' then 'PASS' else 'FAIL' end, v_msg);

  -- 4. Parent leaves call A (call ends): now they can be added.
  reset role;
  update public.call_participants set left_at = now() where call_id = v_callA;
  update public.calls set status = 'ended', ended_at = now() where id = v_callA;
  perform set_config('role', 'authenticated', true);
  begin
    perform public.kiosk_add_to_call(v_callB, 1);
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s parent free again, add to call: %s', case when v_msg = 'ok' then 'PASS' else 'FAIL' end, v_msg);

  -- 5. Same student calls the same parent again from the same kiosk (old call replaced): allowed.
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  reset role;
  update public.calls set status = 'connected', ended_at = null where id = v_callA;
  update public.call_participants set left_at = null where call_id = v_callA;
  update public.call_participants set outcome = 'missed' where call_id = v_callB and contact_slot = 1;
  perform set_config('role', 'authenticated', true);
  begin
    perform public.kiosk_start_call(sess1, 1, 'audio');
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s same student re-calls (replaces own call): %s', case when v_msg = 'ok' then 'PASS' else 'FAIL' end, v_msg);

  reset role;
  raise exception 'TEST RESULT: %', r;
end $$;
