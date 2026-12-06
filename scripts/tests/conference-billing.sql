-- Conference billing: each family member has their own meter (2026-11-18).
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/conference-billing.sql
-- Needs: a paired kiosk and a student with at least 2 contacts.
--
-- Story (times from the start of the call), for video and audio:
--   0:00 Mom joins · 1:05 Dad joins · 2:55 Dad leaves · 4:10 call ends
--   Mom pays at 0:00 1:00+ 2:00+ 3:00+ 4:00+ = 5 minutes
--   Dad pays at 1:05 2:05+               = 2 minutes   → 7 × rate (video 17.5, audio 14)
do $$
declare
  r text := '';
  v_kiosk record;
  v_student uuid;
  v_slot1 int; v_slot2 int;
  v_call uuid; v_room text;
  v_mom uuid; v_dad uuid;
  t0 timestamptz := now() - interval '250 seconds';
  t text;
  v_rate numeric;
  v_total numeric;
  v_n int; v_m int;
  v_ok boolean;
  v_status json;
  v_bal numeric;
begin
  select id, auth_user_id into v_kiosk from public.kiosks where auth_user_id is not null and is_enabled order by paired_at desc limit 1;
  select sc1.student_id, sc1.slot, sc2.slot into v_student, v_slot1, v_slot2
    from public.student_contacts sc1
    join public.student_contacts sc2 on sc2.student_id = sc1.student_id and sc2.slot > sc1.slot
   limit 1;
  update public.students set balance = 100 where id = v_student;

  foreach t in array array['video', 'audio'] loop
    update public.calls set status = 'ended', ended_at = now()
     where (student_id = v_student or kiosk_id = v_kiosk.id) and status in ('ringing', 'connected');
    v_rate := public.call_rate(t);
    v_room := 'hb-test-' || gen_random_uuid();
    insert into public.calls (student_id, kiosk_id, call_type, status, connected_at, livekit_room)
    values (v_student, v_kiosk.id, t, 'connected', t0, v_room)
    returning id into v_call;

    -- 0:00 Mom joins
    insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, invited_at, meter_started_at)
    select v_call, v_slot1, phone, 'joined', t0, t0 - interval '10 seconds', t0
      from public.student_contacts where student_id = v_student and slot = v_slot1
    returning id into v_mom;
    perform public.charge_due_minutes(v_call, t0);
    perform public.charge_due_minutes(v_call, t0 + interval '60 seconds');  -- 1:00 exactly: still minute 1
    select tokens_charged into v_total from public.calls where id = v_call;
    r := r || format(E'\n%s %s 1:00 = 1 min: %s', case when v_total = v_rate then 'PASS' else 'FAIL' end, t, v_total);

    -- 1:05 Dad joins: Mom's minute 2 (started at 1:00) + Dad's minute 1
    insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, invited_at, meter_started_at, is_added)
    select v_call, v_slot2, phone, 'joined', t0 + interval '65 seconds', t0 + interval '50 seconds', t0 + interval '65 seconds', true
      from public.student_contacts where student_id = v_student and slot = v_slot2
    returning id into v_dad;
    perform public.charge_due_minutes(v_call, t0 + interval '65 seconds');
    select tokens_charged into v_total from public.calls where id = v_call;
    r := r || format(E'\n%s %s 1:05 Dad joins: %s', case when v_total = 3 * v_rate then 'PASS' else 'FAIL' end, t, v_total);

    -- What the kiosk sees: 2 people, next charge = Mom's minute 3 at 2:00
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_kiosk.auth_user_id, 'role', 'authenticated')::text, true);
    v_status := public.kiosk_call_status(v_call);
    reset role;
    r := r || format(E'\n%s %s kiosk %s/min, base %s, next at 2:00',
      case when (v_status->>'rate')::numeric = 2 * v_rate and (v_status->>'base_rate')::numeric = v_rate
                and (v_status->>'paid_until')::timestamptz = t0 + interval '120 seconds' then 'PASS' else 'FAIL' end,
      t, v_status->>'rate', v_status->>'base_rate');

    -- 2:55 Dad leaves: Mom's minute 3 (2:00) + Dad's minute 2 (2:05) are paid first
    perform public.charge_due_minutes(v_call, t0 + interval '175 seconds');
    update public.call_participants set left_at = t0 + interval '175 seconds' where id = v_dad;

    -- 4:10 call ends: Mom's minutes 4 (3:00) and 5 (4:00); nothing more for Dad
    perform public.charge_due_minutes(v_call, t0 + interval '250 seconds');
    select tokens_charged into v_total from public.calls where id = v_call;
    select count(*) into v_n from public.call_charges where participant_id = v_mom;
    select count(*) into v_m from public.call_charges where participant_id = v_dad;
    r := r || format(E'\n%s %s total %s (Mom %s min, Dad %s min)',
      case when v_total = 7 * v_rate and v_n = 5 and v_m = 2 then 'PASS' else 'FAIL' end, t, v_total, v_n, v_m);
  end loop;

  -- Rejoining after the kiosk added them again = a new meter (minute 1 charged again); a repeated
  -- "joined" message from LiveKit charges nothing extra. Uses the real webhook function.
  -- (Since 2026-12-06 a person who left can only come back when the kiosk re-invites them, so Dad's
  -- row is 'ringing' here: he left, then "Add person" rang him again. Without the re-invite he is
  -- not let back in: scripts/tests/call-join-rules.sql.)
  update public.calls set status = 'ended', ended_at = now()
   where (student_id = v_student or kiosk_id = v_kiosk.id) and status in ('ringing', 'connected');
  v_room := 'hb-test-' || gen_random_uuid();
  insert into public.calls (student_id, kiosk_id, call_type, status, connected_at, livekit_room)
  values (v_student, v_kiosk.id, 'video', 'connected', now() - interval '200 seconds', v_room)
  returning id into v_call;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, invited_at, meter_started_at, meter_minutes)
  select v_call, v_slot1, phone, 'joined', now() - interval '200 seconds', now() - interval '210 seconds', now() - interval '20 seconds', 1
    from public.student_contacts where student_id = v_student and slot = v_slot1;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, left_at, invited_at, meter_started_at, meter_minutes, is_added)
  select v_call, v_slot2, phone, 'ringing', now() - interval '150 seconds', now() - interval '60 seconds', now() - interval '20 seconds',
         now() - interval '150 seconds', 2, true
    from public.student_contacts where student_id = v_student and slot = v_slot2
  returning id into v_dad;
  perform public.call_parent_joined(v_room, v_slot2);  -- Dad comes back
  perform public.call_parent_joined(v_room, v_slot2);  -- the same message again
  select count(*) into v_n from public.call_charges where participant_id = v_dad;
  select meter_minutes into v_m from public.call_participants where id = v_dad;
  r := r || format(E'\n%s rejoin: new meter, 1 charge (%s, meter %s)',
    case when v_n = 1 and v_m = 1 then 'PASS' else 'FAIL' end, v_n, v_m);

  -- Not enough tokens for a due minute: nothing charged, and the whole call ends.
  update public.calls set status = 'ended', ended_at = now()
   where (student_id = v_student or kiosk_id = v_kiosk.id) and status in ('ringing', 'connected');
  update public.students set balance = 5 where id = v_student;
  insert into public.calls (student_id, kiosk_id, call_type, status, connected_at, livekit_room)
  values (v_student, v_kiosk.id, 'video', 'connected', t0, 'hb-test-' || gen_random_uuid())
  returning id into v_call;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, invited_at, meter_started_at)
  select v_call, slot, phone, 'joined', t0 + make_interval(secs => case when slot = v_slot1 then 0 else 30 end),
         t0 - interval '10 seconds', t0 + make_interval(secs => case when slot = v_slot1 then 0 else 30 end)
    from public.student_contacts where student_id = v_student and slot in (v_slot1, v_slot2);
  perform public.charge_due_minutes(v_call, t0);                          -- Mom minute 1 → 2.5 left
  perform public.charge_due_minutes(v_call, t0 + interval '30 seconds');  -- Dad minute 1 → 0 left
  v_ok := public.charge_due_minutes(v_call, t0 + interval '61 seconds');  -- Mom minute 2 needs 2.5
  select balance into v_bal from public.students where id = v_student;
  perform public.bill_call(v_call);
  r := r || format(E'\n%s no tokens: charged? %s, balance %s, call %s/%s',
    case when not v_ok and v_bal = 0
              and exists (select 1 from public.calls where id = v_call and status = 'ended' and end_reason = 'no_balance')
         then 'PASS' else 'FAIL' end,
    v_ok, v_bal, (select status from public.calls where id = v_call), (select end_reason from public.calls where id = v_call));

  raise exception 'TEST RESULT: %', r;
end $$;
