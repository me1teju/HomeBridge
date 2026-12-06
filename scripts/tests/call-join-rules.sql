-- Call join rules (migration 20261206151639, security audit 2026-12-06):
--  #3 a family member who declined, was missed or hung up can't get back in (no room pass, and the
--     webhook's call_parent_allowed() says no); only a ring (or the kiosk's re-invite) lets them in.
--  #4 a late "joined" from the connection that is already leaving doesn't cancel the leave.
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/call-join-rules.sql
-- Needs: one paired, enabled kiosk. Makes its own throwaway student and parents.
do $$
declare
  r      text := '';
  k1     record;
  s1     uuid;
  sess1  uuid;
  v_call uuid;
  v_room text;
  v_msg  text;
  v_n    int;
  v_bal  numeric;
  v_bal2 numeric;
  v_pend timestamptz;
  pMum   uuid := gen_random_uuid();
  pDad   uuid := gen_random_uuid();
begin
  select id, auth_user_id into k1 from public.kiosks where auth_user_id is not null and is_enabled order by paired_at desc limit 1;
  update public.calls set status = 'ended', ended_at = now() where status in ('ringing', 'connected');
  update public.kiosk_sessions set ended_at = now() where ended_at is null;

  insert into public.students (student_code, full_name) values ('ZZJOIN-01', 'Join Test') returning id into s1;
  update public.students set balance = 100 where id = s1;
  insert into public.student_contacts (student_id, slot, contact_name, phone) values
    (s1, 1, 'Join Mum', '+919000000301'),
    (s1, 2, 'Join Dad', '+919000000302');
  insert into auth.users (id, email, aud, role) values
    (pMum, 'zz-join-mum-' || pMum || '@example.invalid', 'authenticated', 'authenticated'),
    (pDad, 'zz-join-dad-' || pDad || '@example.invalid', 'authenticated', 'authenticated');
  insert into public.parents (id, phone, email, full_name) values
    (pMum, '+919000000301', 'zz-join-mum-' || pMum || '@example.invalid', 'Join Mum'),
    (pDad, '+919000000302', 'zz-join-dad-' || pDad || '@example.invalid', 'Join Dad');
  insert into public.kiosk_sessions (kiosk_id, student_id) values (k1.id, s1) returning id into sess1;

  -- The kiosk calls Mum.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  v_call := (public.kiosk_start_call(sess1, 1, 'audio') ->> 'call_id')::uuid;
  reset role;
  select livekit_room into v_room from public.calls where id = v_call;

  -- 1. Mum, being rung, gets a room pass.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', pMum, 'role', 'authenticated')::text, true);
  begin
    perform public.parent_answer_call(v_call);
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  #3 a parent being rung can answer (%s)', case when v_msg = 'ok' then 'PASS' else 'FAIL' end, v_msg);
  reset role;
  perform public.call_kiosk_joined(v_room, 'KI_1');
  perform public.call_parent_joined(v_room, 1, 'PA_1');
  r := r || format(E'\n%s  #3 ... joins and may stay (call_parent_allowed)',
    case when public.call_parent_allowed(v_room, 1) then 'PASS' else 'FAIL' end);

  -- The kiosk adds Dad; Dad declines.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  perform public.kiosk_add_to_call(v_call, 2);
  perform set_config('request.jwt.claims', json_build_object('sub', pDad, 'role', 'authenticated')::text, true);
  perform public.parent_decline_call(v_call);

  -- 2. Dad, having declined, gets no room pass (the call link / Answer again).
  begin
    perform public.parent_answer_call(v_call);
    v_msg := 'allowed';
  exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  #3 a parent who declined can''t get back in (%s)',
    case when v_msg = 'You are no longer in this call.' then 'PASS' else 'FAIL' end, v_msg);

  -- 3. Dad joins anyway with an old room pass: no meter, no charge, and he is to be removed.
  reset role;
  select balance into v_bal from public.students where id = s1;
  perform public.call_parent_joined(v_room, 2, 'PA_D1');
  select balance into v_bal2 from public.students where id = s1;
  select count(*) into v_n from public.call_participants where call_id = v_call and contact_slot = 2 and outcome = 'joined';
  r := r || format(E'\n%s  #3 ... joining with an old pass: not let in, not charged, removed (balance %s -> %s)',
    case when v_n = 0 and v_bal2 = v_bal and not public.call_parent_allowed(v_room, 2) then 'PASS' else 'FAIL' end, v_bal, v_bal2);

  -- 4. The kiosk adds Dad again (a new ring): now he can answer and join, with a new meter.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  perform public.kiosk_add_to_call(v_call, 2);
  perform set_config('request.jwt.claims', json_build_object('sub', pDad, 'role', 'authenticated')::text, true);
  begin
    perform public.parent_answer_call(v_call);
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm; end;
  reset role;
  perform public.call_parent_joined(v_room, 2, 'PA_D2');
  r := r || format(E'\n%s  #3 after the kiosk adds him again he can answer and join (%s)',
    case when v_msg = 'ok' and public.call_parent_allowed(v_room, 2) then 'PASS' else 'FAIL' end, v_msg);

  -- 5. Dad hangs up (End button): he can't come back without a new ring.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', pDad, 'role', 'authenticated')::text, true);
  perform public.parent_leave_call(v_call);
  begin
    perform public.parent_answer_call(v_call);
    v_msg := 'allowed';
  exception when others then v_msg := sqlerrm; end;
  reset role;
  r := r || format(E'\n%s  #3 a parent who hung up can''t get back in (%s)',
    case when v_msg = 'You are no longer in this call.' then 'PASS' else 'FAIL' end, v_msg);

  -- 6. Mum's network drops (left, grace starts) and she reconnects: still allowed (same meter).
  perform public.call_participant_left(v_room, 1, 'PA_1');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', pMum, 'role', 'authenticated')::text, true);
  begin
    perform public.parent_answer_call(v_call);
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm; end;
  reset role;
  r := r || format(E'\n%s  #3 a parent still in the call (reconnecting within the grace) can get a pass (%s)',
    case when v_msg = 'ok' then 'PASS' else 'FAIL' end, v_msg);

  -- 7. #4: a late "joined" from the SAME connection that left doesn't cancel the leave...
  perform public.call_parent_joined(v_room, 1, 'PA_1');
  select left_pending_at into v_pend from public.call_participants where call_id = v_call and contact_slot = 1;
  r := r || format(E'\n%s  #4 late "joined" from the connection that left: leave still pending',
    case when v_pend is not null then 'PASS' else 'FAIL' end);
  -- ... but a real reconnect (new connection id) does.
  perform public.call_parent_joined(v_room, 1, 'PA_2');
  select left_pending_at into v_pend from public.call_participants where call_id = v_call and contact_slot = 1;
  r := r || format(E'\n%s  #4 real reconnect (new connection): leave cancelled, same meter',
    case when v_pend is null and public.call_parent_allowed(v_room, 1) then 'PASS' else 'FAIL' end);

  -- 8. #4 for the kiosk.
  perform public.call_participant_left(v_room, null, 'KI_1');
  perform public.call_kiosk_joined(v_room, 'KI_1');
  select kiosk_left_at into v_pend from public.calls where id = v_call;
  r := r || format(E'\n%s  #4 kiosk: late "joined" from the connection that left: leave still pending',
    case when v_pend is not null then 'PASS' else 'FAIL' end);
  perform public.call_kiosk_joined(v_room, 'KI_2');
  select kiosk_left_at into v_pend from public.calls where id = v_call;
  r := r || format(E'\n%s  #4 kiosk: real reconnect (new connection): leave cancelled',
    case when v_pend is null then 'PASS' else 'FAIL' end);

  -- 9. Rights: the new helper is server-only.
  r := r || format(E'\n%s  call_parent_allowed is server-only',
    case when not has_function_privilege('authenticated', 'public.call_parent_allowed(text, integer)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.call_parent_allowed(text, integer)', 'EXECUTE')
          and has_function_privilege('service_role', 'public.call_parent_allowed(text, integer)', 'EXECUTE')
         then 'PASS' else 'FAIL' end);

  raise exception 'TEST RESULT: % passed, % failed%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    r;
end;
$$;
