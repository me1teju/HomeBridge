-- Super app Insights summary (super_insights). Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/insights.sql
do $$
declare
  r text := '';
  v_zone uuid := gen_random_uuid();
  v_super uuid;
  v_student uuid;
  v_kiosk uuid;
  v_rech bigint;
  v0 json;
  v1 json;
  v_zrow json;
  v_krow json;
  v_hour int := extract(hour from now() at time zone 'Asia/Kolkata')::int;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_conf uuid;
  v_pa uuid;
  v_pb uuid;
begin
  select id into v_super from public.staff
   where role = 'super_user' and is_active and deleted_at is null limit 1;

  -- Throwaway zone, student and kiosk.
  insert into auth.users (id, email, aud, role)
  values (v_zone, 'zone-' || v_zone || '@zones.homebridge.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, login_id, is_active)
  values (v_zone, 'Insights Test Zone', 'operator', 'ZZINS-99', true);
  insert into public.students (student_code, full_name) values ('ZZINS-01', 'Insights Test')
  returning id into v_student;
  insert into public.kiosks (name, location, operator_id) values ('ZZ Insights Kiosk', 'Test', v_zone)
  returning id into v_kiosk;

  -- Before: the summary as a super user.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated')::text, true);
  v0 := public.super_insights(v_today - 6, v_today);
  reset role;

  -- Add: 2 recharges by the zone (100 + 50, the 100 undone), 1 contact fee (50),
  -- 1 answered call (3 min, 6 tokens) and 1 missed call on the test kiosk.
  insert into public.recharges (student_id, student_code, staff_id, staff_name, amount, new_balance)
  values (v_student, 'ZZINS-01', v_zone, 'Insights Test Zone', 100, 100) returning id into v_rech;
  insert into public.recharges (student_id, student_code, staff_id, staff_name, amount, new_balance)
  values (v_student, 'ZZINS-01', v_zone, 'Insights Test Zone', 50, 150);
  insert into public.recharge_reversals (recharge_id, staff_id, staff_name, amount, new_balance, reason)
  values (v_rech, v_zone, 'Insights Test Zone', 100, 50, 'test');
  insert into public.contact_fees (student_id, student_code, slot, contact_name, phone, staff_id, staff_name, amount, new_balance)
  values (v_student, 'ZZINS-01', 1, 'Test', '+9100000123', v_zone, 'Insights Test Zone', 50, 0);
  insert into public.calls (student_id, kiosk_id, call_type, status, connected_at, ended_at, tokens_charged, end_reason)
  values (v_student, v_kiosk, 'video', 'ended', now() - interval '3 minutes', now(), 6, 'hung_up');
  insert into public.calls (student_id, kiosk_id, call_type, status, ended_at, end_reason)
  values (v_student, v_kiosk, 'audio', 'missed', now(), 'no_answer');
  insert into public.calls (student_id, kiosk_id, call_type, is_conference, status, connected_at, ended_at, tokens_charged, end_reason)
  values (v_student, v_kiosk, 'audio', true, 'ended', now() - interval '2 minutes', now(), 3, 'hung_up')
  returning id into v_conf;
  -- Two parents in it together from the start, one charged minute each (2 × 1.5 = 3 tokens).
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, meter_started_at)
  values (v_conf, 1, '+919000000001', 'joined', now() - interval '2 minutes', now() - interval '2 minutes')
  returning id into v_pa;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, meter_started_at, is_added)
  values (v_conf, 2, '+919000000002', 'joined', now() - interval '2 minutes', now() - interval '2 minutes', true)
  returning id into v_pb;
  insert into public.call_charges (call_id, participant_id, stint_started_at, minute_number, tokens, balance_after)
  values (v_conf, v_pa, now() - interval '2 minutes', 1, 1.5, 0),
         (v_conf, v_pb, now() - interval '2 minutes', 1, 1.5, 0);

  perform set_config('role', 'authenticated', true);
  v1 := public.super_insights(v_today - 6, v_today);
  reset role;

  -- 1. Money totals moved by exactly what was added.
  r := r || format(E'\n%s  recharged +150 (got %s)', case when (v1#>>'{money,recharged}')::numeric - (v0#>>'{money,recharged}')::numeric = 150 then 'PASS' else 'FAIL' end,
                   (v1#>>'{money,recharged}')::numeric - (v0#>>'{money,recharged}')::numeric);
  r := r || format(E'\n%s  undone +100, undos +1', case when (v1#>>'{money,reversed}')::numeric - (v0#>>'{money,reversed}')::numeric = 100
                                                       and (v1#>>'{money,undos}')::int - (v0#>>'{money,undos}')::int = 1 then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  contact fees +50', case when (v1#>>'{money,fees}')::numeric - (v0#>>'{money,fees}')::numeric = 50 then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  call tokens +9', case when (v1#>>'{money,call_tokens}')::numeric - (v0#>>'{money,call_tokens}')::numeric = 9 then 'PASS' else 'FAIL' end);

  -- 1b. Tokens by kind: audio +1 call/0 tokens, video +6, conference +3 (an audio conference counts as conference).
  r := r || format(E'\n%s  by kind: audio/video/conference in order, +0/+6/+3 tokens, +1 call each',
    case when v1#>'{money,by_kind}'->0->>'kind' = 'audio' and v1#>'{money,by_kind}'->1->>'kind' = 'video'
          and v1#>'{money,by_kind}'->2->>'kind' = 'conference'
          and (v1#>'{money,by_kind}'->0->>'tokens')::numeric - (v0#>'{money,by_kind}'->0->>'tokens')::numeric = 0
          and (v1#>'{money,by_kind}'->1->>'tokens')::numeric - (v0#>'{money,by_kind}'->1->>'tokens')::numeric = 6
          and (v1#>'{money,by_kind}'->2->>'tokens')::numeric - (v0#>'{money,by_kind}'->2->>'tokens')::numeric = 3
          and (v1#>'{money,by_kind}'->0->>'calls')::int - (v0#>'{money,by_kind}'->0->>'calls')::int = 1
          and (v1#>'{money,by_kind}'->1->>'calls')::int - (v0#>'{money,by_kind}'->1->>'calls')::int = 1
          and (v1#>'{money,by_kind}'->2->>'calls')::int - (v0#>'{money,by_kind}'->2->>'calls')::int = 1
         then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  money per hour: this hour +150 recharged, +9 call tokens',
    case when json_array_length(v1#>'{money,per_hour}') = 24
          and (v1#>'{money,per_hour}'->v_hour->>'recharged')::numeric - (v0#>'{money,per_hour}'->v_hour->>'recharged')::numeric = 150
          and (v1#>'{money,per_hour}'->v_hour->>'call_tokens')::numeric - (v0#>'{money,per_hour}'->v_hour->>'call_tokens')::numeric = 9
         then 'PASS' else 'FAIL' end);

  -- 2. 7 India days, ending today; today's bar holds the new money.
  r := r || format(E'\n%s  7 days, last is today', case when json_array_length(v1#>'{money,per_day}') = 7
                                                     and (v1#>'{money,per_day}'->6->>'day')::date = v_today then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  today recharged +150', case when (v1#>'{money,per_day}'->6->>'recharged')::numeric
                                                          - (v0#>'{money,per_day}'->6->>'recharged')::numeric = 150 then 'PASS' else 'FAIL' end);

  -- 3. The zone's own row.
  select z into v_zrow from json_array_elements(v1#>'{money,per_zone}') z where z->>'id' = v_zone::text;
  r := r || format(E'\n%s  zone row: 2 recharges, 150, 1 undo of 100',
    case when (v_zrow->>'recharges')::int = 2 and (v_zrow->>'recharged')::numeric = 150
          and (v_zrow->>'undos')::int = 1 and (v_zrow->>'reversed')::numeric = 100 then 'PASS' else 'FAIL' end);

  -- 4. The kiosk's own row and the hour strip.
  select k into v_krow from json_array_elements(v1#>'{kiosks,per_kiosk}') k where k->>'id' = v_kiosk::text;
  r := r || format(E'\n%s  kiosk row: 3 calls, 2 answered, 5 min, 9 tokens, zone ZZINS-99',
    case when (v_krow->>'calls')::int = 3 and (v_krow->>'answered')::int = 2 and (v_krow->>'talk_minutes')::numeric = 5
          and (v_krow->>'tokens')::numeric = 9 and v_krow->>'zone_login' = 'ZZINS-99' then 'PASS' else 'FAIL' end);
  r := r || format(E'\n%s  24 hours; this hour +3 calls, +2 answered',
    case when json_array_length(v1#>'{kiosks,by_hour}') = 24
          and (v1#>'{kiosks,by_hour}'->v_hour->>'calls')::int - (v0#>'{kiosks,by_hour}'->v_hour->>'calls')::int = 3
          and (v1#>'{kiosks,by_hour}'->v_hour->>'answered')::int - (v0#>'{kiosks,by_hour}'->v_hour->>'answered')::int = 2
         then 'PASS' else 'FAIL' end);

  -- 5. Date ranges: Today = 1 day; a past range doesn't see today's rows; the end is never
  --    past today; start after end and more than 366 days are refused in plain words.
  perform set_config('role', 'authenticated', true);
  v0 := public.super_insights(v_today, v_today);
  r := r || format(E'\n%s  today only: 1 day, has the new recharges', case when (v0->>'days')::int = 1
         and (v0#>>'{money,recharged}')::numeric >= 150 then 'PASS' else 'FAIL' end);
  v0 := public.super_insights(v_today - 10, v_today - 1);
  r := r || format(E'\n%s  past range: 10 days, no test zone money', case when (v0->>'days')::int = 10
         and not exists (select 1 from json_array_elements(v0#>'{money,per_zone}') z
                          where z->>'id' = v_zone::text and (z->>'recharges')::int > 0) then 'PASS' else 'FAIL' end);
  v0 := public.super_insights(v_today - 2, v_today + 5);
  r := r || format(E'\n%s  future end -> today (3 days)', case when (v0->>'days')::int = 3
         and (v0->>'to_day')::date = v_today then 'PASS' else 'FAIL' end);
  begin
    perform public.super_insights(v_today, v_today - 1);
    r := r || E'\nFAIL  start after end was ALLOWED';
  exception when others then
    r := r || format(E'\n%s  start after end refused (%s)', case when sqlerrm like 'The start date must be%' then 'PASS' else 'FAIL' end, sqlerrm);
  end;
  begin
    perform public.super_insights(v_today - 400, v_today);
    r := r || E'\nFAIL  400 days was ALLOWED';
  exception when others then
    r := r || format(E'\n%s  400 days refused (%s)', case when sqlerrm = 'Please choose at most 366 days.' then 'PASS' else 'FAIL' end, sqlerrm);
  end;

  -- 5b. Zone filter: only the test zone → exactly its own money, kiosk and calls.
  --     An empty list means all zones (same as no list).
  v0 := public.super_insights(v_today - 6, v_today, array[v_zone]);
  r := r || format(E'\n%s  one zone: 150 recharged, 1 undo, 50 fees, 9 call tokens, 1 zone row, 1 kiosk row',
    case when (v0#>>'{money,recharged}')::numeric = 150 and (v0#>>'{money,undos}')::int = 1
          and (v0#>>'{money,fees}')::numeric = 50 and (v0#>>'{money,call_tokens}')::numeric = 9
          and json_array_length(v0#>'{money,per_zone}') = 1 and json_array_length(v0#>'{kiosks,per_kiosk}') = 1
          and (v0#>'{kiosks,per_kiosk}'->0->>'id') = v_kiosk::text
          and (v0#>'{money,by_kind}'->2->>'tokens')::numeric = 3
         then 'PASS' else 'FAIL' end);
  v0 := public.super_insights(v_today - 6, v_today, array[]::uuid[]);
  r := r || format(E'\n%s  empty zone list = all zones',
    case when (v0#>>'{money,recharged}')::numeric = (v1#>>'{money,recharged}')::numeric
          and (v0#>>'{money,call_tokens}')::numeric = (v1#>>'{money,call_tokens}')::numeric
          and v0->'zones' is not null and json_typeof(v0->'zones') = 'null'
         then 'PASS' else 'FAIL' end);

  -- 6. A zone, and a not-logged-in caller, are refused.
  perform set_config('request.jwt.claims', json_build_object('sub', v_zone, 'role', 'authenticated')::text, true);
  begin
    perform public.super_insights(v_today - 6, v_today);
    r := r || E'\nFAIL  zone was ALLOWED';
  exception when others then
    r := r || format(E'\n%s  zone refused (%s)', case when sqlerrm = 'Only super users can see insights.' then 'PASS' else 'FAIL' end, sqlerrm);
  end;
  reset role;
  perform set_config('role', 'anon', true);
  begin
    perform public.super_insights(v_today - 6, v_today);
    r := r || E'\nFAIL  anon was ALLOWED';
  exception when others then
    r := r || E'\nPASS  anon refused';
  end;
  reset role;

  raise exception 'TEST RESULT: %', r;
end $$;
