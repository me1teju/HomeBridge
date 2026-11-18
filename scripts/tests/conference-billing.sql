-- Conference price per parent (2026-11-18). Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/conference-billing.sql
-- Needs: a paired kiosk and a student with at least 2 contacts.
do $$
declare
  r text := '';
  v_kiosk record;
  v_student uuid;
  v_slot1 int; v_slot2 int;
  v_call uuid;
  v_ok boolean;
  v_tokens numeric;
  v_status json;
  t text;
begin
  select id, auth_user_id into v_kiosk from public.kiosks where auth_user_id is not null and is_enabled order by paired_at desc limit 1;
  select sc1.student_id, sc1.slot, sc2.slot into v_student, v_slot1, v_slot2
    from public.student_contacts sc1
    join public.student_contacts sc2 on sc2.student_id = sc1.student_id and sc2.slot > sc1.slot
   limit 1;
  update public.calls set status = 'ended', ended_at = now() where student_id = v_student and status in ('ringing', 'connected');
  update public.students set balance = 100 where id = v_student;

  foreach t in array array['video', 'audio'] loop
    update public.calls set status = 'ended', ended_at = now() where student_id = v_student and status in ('ringing', 'connected');
    insert into public.calls (student_id, kiosk_id, call_type, status, connected_at, livekit_room)
    values (v_student, v_kiosk.id, t, 'connected', now() - interval '10 seconds', 'hb-test-' || gen_random_uuid())
    returning id into v_call;
    insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, invited_at)
    select v_call, v_slot1, phone, 'joined', now() - interval '10 seconds', now() - interval '20 seconds'
      from public.student_contacts where student_id = v_student and slot = v_slot1;

    -- Minute 1: one parent.
    perform public.charge_due_minutes(v_call, now());
    select tokens into v_tokens from public.call_charges where call_id = v_call and minute_number = 1;
    r := r || format(E'\n%s  %s minute 1, 1 parent: %s', case when v_tokens = public.call_rate(t) then 'PASS' else 'FAIL' end, t, v_tokens);

    -- Minute 2: the second parent joined during minute 1.
    insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, invited_at, is_added)
    select v_call, v_slot2, phone, 'joined', now() - interval '5 seconds', now() - interval '15 seconds', true
      from public.student_contacts where student_id = v_student and slot = v_slot2;
    update public.calls set connected_at = now() - interval '70 seconds' where id = v_call;
    perform public.charge_due_minutes(v_call, now());
    select tokens into v_tokens from public.call_charges where call_id = v_call and minute_number = 2;
    r := r || format(E'\n%s  %s minute 2, 2 parents: %s', case when v_tokens = 2 * public.call_rate(t) then 'PASS' else 'FAIL' end, t, v_tokens);

    -- What the kiosk sees now.
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_kiosk.auth_user_id, 'role', 'authenticated')::text, true);
    v_status := public.kiosk_call_status(v_call);
    reset role;
    r := r || format(E'\n%s  %s kiosk shows %s/min (base %s)',
      case when (v_status->>'rate')::numeric = 2 * public.call_rate(t) and (v_status->>'base_rate')::numeric = public.call_rate(t) then 'PASS' else 'FAIL' end,
      t, v_status->>'rate', v_status->>'base_rate');

    -- Minute 3: the second parent left.
    update public.call_participants set left_at = now() where call_id = v_call and contact_slot = v_slot2;
    update public.calls set connected_at = now() - interval '130 seconds' where id = v_call;
    perform public.charge_due_minutes(v_call, now());
    select tokens into v_tokens from public.call_charges where call_id = v_call and minute_number = 3;
    r := r || format(E'\n%s  %s minute 3, back to 1 parent: %s', case when v_tokens = public.call_rate(t) then 'PASS' else 'FAIL' end, t, v_tokens);
  end loop;

  -- Not enough tokens for 2 parents: the minute isn't charged (the call ends).
  update public.calls set status = 'ended', ended_at = now() where student_id = v_student and status in ('ringing', 'connected');
  update public.students set balance = 3 where id = v_student;
  insert into public.calls (student_id, kiosk_id, call_type, status, connected_at, livekit_room)
  values (v_student, v_kiosk.id, 'video', 'connected', now() - interval '10 seconds', 'hb-test-' || gen_random_uuid())
  returning id into v_call;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, invited_at)
  select v_call, slot, phone, 'joined', now() - interval '10 seconds', now() - interval '20 seconds'
    from public.student_contacts where student_id = v_student and slot in (v_slot1, v_slot2);
  v_ok := public.charge_due_minutes(v_call, now());
  r := r || format(E'\n%s  balance 3, video with 2 parents (needs 4): charged? %s',
    case when not v_ok and not exists (select 1 from public.call_charges where call_id = v_call) then 'PASS' else 'FAIL' end, not (not v_ok));

  raise exception 'TEST RESULT: %', r;
end $$;
