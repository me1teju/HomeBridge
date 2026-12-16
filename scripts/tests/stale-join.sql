-- Late "joined" from a connection that already left (migration 20261216055121, security audit
-- run 2 lead 3): it must not cancel a newer leave, start a new meter after a re-invite, or cancel
-- the kiosk's leave. A real reconnect (new connection id) still works.
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/stale-join.sql
-- Needs: one paired, enabled kiosk. Makes its own throwaway student and parent.
do $$
declare
  r      text := '';
  k1     record;
  s1     uuid;
  sess1  uuid;
  v_call uuid;
  v_room text;
  v_bal  numeric;
  v_bal2 numeric;
  v_pend timestamptz;
  v_out  text;
  v_meter timestamptz;
  pMum   uuid := gen_random_uuid();
begin
  select id, auth_user_id into k1 from public.kiosks where auth_user_id is not null and is_enabled order by paired_at desc limit 1;
  update public.calls set status = 'ended', ended_at = now() where status in ('ringing', 'connected');
  update public.kiosk_sessions set ended_at = now() where ended_at is null;

  insert into public.students (student_code, full_name) values ('ZZSTALE-01', 'Stale Join Test') returning id into s1;
  update public.students set balance = 100 where id = s1;
  insert into public.student_contacts (student_id, slot, contact_name, phone) values
    (s1, 1, 'Stale Mum', '+919000000311');
  insert into auth.users (id, email, aud, role) values
    (pMum, 'zz-stale-mum-' || pMum || '@example.invalid', 'authenticated', 'authenticated');
  insert into public.parents (id, phone, email, full_name) values
    (pMum, '+919000000311', 'zz-stale-mum-' || pMum || '@example.invalid', 'Stale Mum');
  insert into public.kiosk_sessions (kiosk_id, student_id) values (k1.id, s1) returning id into sess1;

  -- The kiosk calls Mum; kiosk connection K1 and Mum's connection A join.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  v_call := (public.kiosk_start_call(sess1, 1, 'audio') ->> 'call_id')::uuid;
  reset role;
  select livekit_room into v_room from public.calls where id = v_call;
  perform public.call_kiosk_joined(v_room, 'ST_K1');
  perform public.call_parent_joined(v_room, 1, 'ST_A');

  -- 1. A drops, Mum reconnects as B (real reconnect: leave cancelled).
  perform public.call_participant_left(v_room, 1, 'ST_A');
  perform public.call_parent_joined(v_room, 1, 'ST_B');
  select left_pending_at into v_pend from public.call_participants where call_id = v_call and contact_slot = 1;
  r := r || format(E'\n%s real reconnect (new connection B) cancels the leave',
    case when v_pend is null then 'PASS' else 'FAIL' end);

  -- 2. B leaves too, then A's "joined" arrives late: B's leave must stay pending.
  perform public.call_participant_left(v_room, 1, 'ST_B');
  perform public.call_parent_joined(v_room, 1, 'ST_A');
  select left_pending_at into v_pend from public.call_participants where call_id = v_call and contact_slot = 1;
  r := r || format(E'\n%s late "joined" from old connection A after B left: leave still pending (was the bug)',
    case when v_pend is not null then 'PASS' else 'FAIL' end);

  -- 3. Mum is fully out (as after the 15 s grace / hang-up), the kiosk rings her again,
  --    and a late "joined" from B arrives: no new meter, no charge, still ringing.
  update public.call_participants set left_at = now(), left_pending_at = null
   where call_id = v_call and contact_slot = 1;
  -- (The clock stands still inside this test, so a new meter would start at the very same time as
  --  the first one; move the first meter's charges 5 minutes back so the two don't collide.)
  update public.call_charges set stint_started_at = stint_started_at - interval '5 minutes'
   where call_id = v_call;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);
  perform public.kiosk_add_to_call(v_call, 1);
  reset role;
  select balance into v_bal from public.students where id = s1;
  perform public.call_parent_joined(v_room, 1, 'ST_B');
  select balance into v_bal2 from public.students where id = s1;
  select outcome, meter_started_at into v_out, v_meter from public.call_participants where call_id = v_call and contact_slot = 1;
  r := r || format(E'\n%s late "joined" from B after a re-ring: not charged, still ringing (balance %s -> %s, outcome %s)',
    case when v_bal2 = v_bal and v_out = 'ringing' then 'PASS' else 'FAIL' end, v_bal, v_bal2, v_out);

  -- 4. Mum really answers the re-ring (new connection C): new meter, minute 1 charged.
  perform public.call_parent_joined(v_room, 1, 'ST_C');
  select balance into v_bal2 from public.students where id = s1;
  select outcome into v_out from public.call_participants where call_id = v_call and contact_slot = 1;
  r := r || format(E'\n%s real answer of the re-ring (connection C): joined and charged (balance %s -> %s)',
    case when v_out = 'joined' and v_bal2 < v_bal and public.call_parent_allowed(v_room, 1) then 'PASS' else 'FAIL' end, v_bal, v_bal2);

  -- 5. Kiosk: K1 drops, kiosk reconnects as K2, K2 leaves, then K1's "joined" arrives late.
  perform public.call_participant_left(v_room, null, 'ST_K1');
  perform public.call_kiosk_joined(v_room, 'ST_K2');
  select kiosk_left_at into v_pend from public.calls where id = v_call;
  r := r || format(E'\n%s kiosk real reconnect (K2) cancels the leave', case when v_pend is null then 'PASS' else 'FAIL' end);
  perform public.call_participant_left(v_room, null, 'ST_K2');
  perform public.call_kiosk_joined(v_room, 'ST_K1');
  select kiosk_left_at into v_pend from public.calls where id = v_call;
  r := r || format(E'\n%s kiosk: late "joined" from old K1 after K2 left: leave still pending (was the bug)',
    case when v_pend is not null then 'PASS' else 'FAIL' end);

  -- 6. The left connections are remembered on the call.
  r := r || format(E'\n%s left connections remembered (%s)',
    case when (select left_sids from public.calls where id = v_call) @> array['ST_A', 'ST_B', 'ST_K1', 'ST_K2'] then 'PASS' else 'FAIL' end,
    (select left_sids from public.calls where id = v_call));

  raise exception 'TEST RESULT: % passed, % failed%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    r;
end;
$$;
