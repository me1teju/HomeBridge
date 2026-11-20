-- Insights "Tokens spent, by kind of call": a call is split by TIME between 1-to-1 and conference.
-- Each scenario gets its own throwaway zone + kiosk and is read through the zone filter.
-- Everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/insights-kind-split.sql
do $$
declare
  r text := '';
  v_super uuid;
  v_student uuid;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  z uuid[] := array[gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  k uuid[] := array[]::uuid[];
  v_kiosk uuid;
  v_call uuid;
  v_a uuid;
  v_b uuid;
  t timestamptz;
  i int;
  v json;
  bk json;
  label text;
begin
  select id into v_super from public.staff
   where role = 'super_user' and is_active and deleted_at is null limit 1;
  insert into public.students (student_code, full_name) values ('ZZKND-01', 'Kind Split Test')
  returning id into v_student;
  for i in 1..3 loop
    insert into auth.users (id, email, aud, role)
    values (z[i], 'zone-' || z[i] || '@zones.homebridge.invalid', 'authenticated', 'authenticated');
    insert into public.staff (id, full_name, role, login_id, is_active)
    values (z[i], 'Kind Test Zone ' || i, 'operator', 'ZZKND-9' || i, true);
    insert into public.kiosks (name, operator_id) values ('ZZ Kind Kiosk ' || i, z[i]) returning id into v_kiosk;
    k := k || v_kiosk;
  end loop;

  -- A. Owner's example: video, 10 min with parent A alone, then parent B added for 5 more min.
  --    A pays minutes 1–15 (2 each), B pays minutes 1–5. Expected: video 20 tokens / 10 min,
  --    conference 20 tokens (A's minutes 11–15 + B's 1–5) / 5 min.
  t := now() - interval '15 minutes';
  insert into public.calls (student_id, kiosk_id, call_type, is_conference, status, connected_at, ended_at, end_reason)
  values (v_student, k[1], 'video', true, 'ended', t, t + interval '15 minutes', 'hung_up') returning id into v_call;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, meter_started_at)
  values (v_call, 1, '+919000000001', 'joined', t, t) returning id into v_a;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, meter_started_at, is_added)
  values (v_call, 2, '+919000000002', 'joined', t + interval '10 minutes', t + interval '10 minutes', true) returning id into v_b;
  insert into public.call_charges (call_id, participant_id, stint_started_at, minute_number, tokens, balance_after)
  select v_call, v_a, t, n, 2, 0 from generate_series(1, 15) n
  union all
  select v_call, v_b, t + interval '10 minutes', n, 2, 0 from generate_series(1, 5) n;

  -- B. The other way round: audio, A and B together for 5 min, then B leaves and A talks 5 more.
  --    A pays 1–10 (1.5 each), B pays 1–5. Expected: conference 15 tokens / 5 min, audio 7.5 / 5 min.
  t := now() - interval '10 minutes';
  insert into public.calls (student_id, kiosk_id, call_type, is_conference, status, connected_at, ended_at, end_reason)
  values (v_student, k[2], 'audio', true, 'ended', t, t + interval '10 minutes', 'hung_up') returning id into v_call;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, meter_started_at)
  values (v_call, 1, '+919000000001', 'joined', t, t) returning id into v_a;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, left_at, meter_started_at, is_added)
  values (v_call, 2, '+919000000002', 'joined', t, t + interval '5 minutes', t, true) returning id into v_b;
  insert into public.call_charges (call_id, participant_id, stint_started_at, minute_number, tokens, balance_after)
  select v_call, v_a, t, n, 1.5, 0 from generate_series(1, 10) n
  union all
  select v_call, v_b, t, n, 1.5, 0 from generate_series(1, 5) n;

  -- C. Re-added parent: video, A for all 10 min; B in from min 2 to 4, leaves, re-added at min 6
  --    until the end (a new meter). Conference = [2,4) + [6,10) = 6 min; 1-to-1 = 4 min.
  --    A: 6 conference minutes + 4 alone; B: 2 + 4 conference minutes. Video 8, conference 24.
  t := now() - interval '10 minutes';
  insert into public.calls (student_id, kiosk_id, call_type, is_conference, status, connected_at, ended_at, end_reason)
  values (v_student, k[3], 'video', true, 'ended', t, t + interval '10 minutes', 'hung_up') returning id into v_call;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, meter_started_at)
  values (v_call, 1, '+919000000001', 'joined', t, t) returning id into v_a;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, left_at, meter_started_at, is_added)
  values (v_call, 2, '+919000000002', 'joined', t + interval '6 minutes', t + interval '4 minutes', t + interval '6 minutes', true)
  returning id into v_b;
  insert into public.call_charges (call_id, participant_id, stint_started_at, minute_number, tokens, balance_after)
  select v_call, v_a, t, n, 2, 0 from generate_series(1, 10) n
  union all
  select v_call, v_b, t + interval '2 minutes', n, 2, 0 from generate_series(1, 2) n
  union all
  select v_call, v_b, t + interval '6 minutes', n, 2, 0 from generate_series(1, 4) n;

  -- Like real billing: the call's total = the sum of its charged minutes.
  update public.calls c set tokens_charged = (select sum(cc.tokens) from public.call_charges cc where cc.call_id = c.id)
   where c.student_id = v_student;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated')::text, true);
  for i in 1..3 loop
    v := public.super_insights(v_today - 1, v_today, array[z[i]]);
    bk := v#>'{money,by_kind}';
    -- [audio tokens, audio min, video tokens, video min, conference tokens, conference min, calls a/v/c]
    label := format('audio %s/%s min, video %s/%s min, conference %s/%s min, calls %s/%s/%s',
      bk->0->>'tokens', bk->0->>'talk_minutes', bk->1->>'tokens', bk->1->>'talk_minutes',
      bk->2->>'tokens', bk->2->>'talk_minutes', bk->0->>'calls', bk->1->>'calls', bk->2->>'calls');
    r := r || format(E'\n%s  %s: %s', case
      when i = 1 and (bk->1->>'tokens')::numeric = 20 and (bk->1->>'talk_minutes')::numeric = 10
                 and (bk->2->>'tokens')::numeric = 20 and (bk->2->>'talk_minutes')::numeric = 5
                 and (bk->0->>'tokens')::numeric = 0
                 and (bk->1->>'calls')::int = 1 and (bk->2->>'calls')::int = 1 and (bk->0->>'calls')::int = 0 then 'PASS'
      when i = 2 and (bk->0->>'tokens')::numeric = 7.5 and (bk->0->>'talk_minutes')::numeric = 5
                 and (bk->2->>'tokens')::numeric = 15 and (bk->2->>'talk_minutes')::numeric = 5
                 and (bk->1->>'tokens')::numeric = 0 then 'PASS'
      when i = 3 and (bk->1->>'tokens')::numeric = 8 and (bk->1->>'talk_minutes')::numeric = 4
                 and (bk->2->>'tokens')::numeric = 24 and (bk->2->>'talk_minutes')::numeric = 6 then 'PASS'
      else 'FAIL' end,
      case i when 1 then 'A: 1-to-1 then conference' when 2 then 'B: conference then 1-to-1' else 'C: parent re-added' end,
      label);
    -- Total by kind always equals the call's billed tokens.
    r := r || format(E'\n%s  %s: kinds add up to the call total (%s)',
      case when (bk->0->>'tokens')::numeric + (bk->1->>'tokens')::numeric + (bk->2->>'tokens')::numeric
                = (v#>>'{money,call_tokens}')::numeric then 'PASS' else 'FAIL' end,
      substr('ABC', i, 1), v#>>'{money,call_tokens}');
  end loop;
  reset role;

  raise exception 'TEST RESULT: %', r;
end $$;
