-- Room passes are bound to the ring they were given for (migration 20261216064701, security audit
-- run 2 lead 4): after a hang-up and a new ring, a pass from the old ring is not let in, not charged
-- and removed; the pass for the new ring works; passes named the old way behave as before.
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/call-pass.sql
-- Needs: one paired, enabled kiosk. Makes its own throwaway student.
do $$
declare
  r      text := '';
  k1     record;
  s1     uuid;
  sess1  uuid;
  v_call uuid;
  v_room text;
  v_ring1 bigint;
  v_ring2 bigint;
  v_bal  numeric;
  v_bal2 numeric;
  v_out  text;
begin
  select id, auth_user_id into k1 from public.kiosks where auth_user_id is not null and is_enabled order by paired_at desc limit 1;
  update public.calls set status = 'ended', ended_at = now() where status in ('ringing', 'connected');
  update public.kiosk_sessions set ended_at = now() where ended_at is null;

  insert into public.students (student_code, full_name) values ('ZZPASS-01', 'Pass Test') returning id into s1;
  update public.students set balance = 100 where id = s1;
  insert into public.student_contacts (student_id, slot, contact_name, phone) values
    (s1, 1, 'Pass Mum', '+919000000321'),
    (s1, 2, 'Pass Dad', '+919000000322');
  insert into public.kiosk_sessions (kiosk_id, student_id) values (k1.id, s1) returning id into sess1;

  -- The kiosk calls Mum (ring 1); Dad is added too and joins, so the call stays on.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  v_call := (public.kiosk_start_call(sess1, 1, 'audio') ->> 'call_id')::uuid;
  perform public.kiosk_add_to_call(v_call, 2);
  reset role;
  select livekit_room into v_room from public.calls where id = v_call;
  v_ring1 := public.call_parent_ring(v_room, 1);
  r := r || format(E'\n%s the ring being answered has a number (%s)', case when v_ring1 is not null then 'PASS' else 'FAIL' end, v_ring1);

  perform public.call_kiosk_joined(v_room, 'PS_K');
  perform public.call_parent_joined(v_room, 2, 'PS_D', public.call_parent_ring(v_room, 2));
  perform public.call_parent_joined(v_room, 1, 'PS_M1', v_ring1);
  r := r || format(E'\n%s pass for the current ring: joins and may stay',
    case when public.call_parent_allowed(v_room, 1, v_ring1) then 'PASS' else 'FAIL' end);

  -- Mum hangs up; the kiosk rings her again (ring 2).
  update public.call_participants set left_at = now() where call_id = v_call and contact_slot = 1;
  update public.call_charges set stint_started_at = stint_started_at - interval '5 minutes' where call_id = v_call;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  perform public.kiosk_add_to_call(v_call, 1);
  reset role;
  v_ring2 := public.call_parent_ring(v_room, 1);
  r := r || format(E'\n%s the new ring has a new number (%s -> %s)',
    case when v_ring2 > v_ring1 then 'PASS' else 'FAIL' end, v_ring1, v_ring2);

  -- The OLD pass (ring 1) joins while she is being rung: not let in, not charged, to be removed.
  select balance into v_bal from public.students where id = s1;
  perform public.call_parent_joined(v_room, 1, 'PS_M2', v_ring1);
  select balance into v_bal2 from public.students where id = s1;
  select outcome into v_out from public.call_participants where call_id = v_call and contact_slot = 1;
  r := r || format(E'\n%s old pass during the new ring: not let in, not charged, removed (outcome %s, balance %s -> %s) (was the bug)',
    case when v_out = 'ringing' and v_bal2 = v_bal and not public.call_parent_allowed(v_room, 1, v_ring1) then 'PASS' else 'FAIL' end,
    v_out, v_bal, v_bal2);

  -- The pass for ring 2 works: joined and charged.
  perform public.call_parent_joined(v_room, 1, 'PS_M3', v_ring2);
  select balance into v_bal2 from public.students where id = s1;
  select outcome into v_out from public.call_participants where call_id = v_call and contact_slot = 1;
  r := r || format(E'\n%s pass for the new ring: joined and charged (balance %s -> %s)',
    case when v_out = 'joined' and v_bal2 < v_bal and public.call_parent_allowed(v_room, 1, v_ring2) then 'PASS' else 'FAIL' end, v_bal, v_bal2);
  r := r || format(E'\n%s ... and the old pass is still not allowed while she is in',
    case when not public.call_parent_allowed(v_room, 1, v_ring1) then 'PASS' else 'FAIL' end);

  -- Passes named the old way (no ring number) behave as before.
  r := r || format(E'\n%s old-style pass (no ring number) still allowed for someone in the call',
    case when public.call_parent_allowed(v_room, 1, null) then 'PASS' else 'FAIL' end);

  -- Rights: server-only.
  r := r || format(E'\n%s new helpers are server-only',
    case when not has_function_privilege('authenticated', 'public.call_parent_ring(text, integer)', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.call_parent_joined(text, integer, text, bigint)', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.call_parent_allowed(text, integer, bigint)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.call_parent_ring(text, integer)', 'EXECUTE')
          and has_function_privilege('service_role', 'public.call_parent_joined(text, integer, text, bigint)', 'EXECUTE')
         then 'PASS' else 'FAIL' end);

  raise exception 'TEST RESULT: % passed, % failed%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    r;
end;
$$;
