-- Insights: average tokens per student per day (super_spend_per_student). Everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/spend-per-student.sql
do $$
declare
  r text := '';
  v_zone uuid := gen_random_uuid();
  v_super uuid;
  v_a uuid;
  v_b uuid;
  v_kz uuid;  -- kiosk in the test zone
  v_ko uuid;  -- kiosk with no zone
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v0 json;
  v1 json;
  z json;
  t json;
begin
  select id into v_super from public.staff
   where role = 'super_user' and is_active and deleted_at is null limit 1;
  insert into auth.users (id, email, aud, role)
  values (v_zone, 'zone-' || v_zone || '@zones.homebridge.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, login_id, is_active)
  values (v_zone, 'Spend Test Zone', 'operator', 'ZZSPD-99', true);

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated')::text, true);
  v0 := public.super_spend_per_student(v_today - 2, v_today);
  reset role;

  -- Students A and B. A logs in at the zone's kiosk and makes 2 calls there (6 + 4 tokens);
  -- B calls from a kiosk with no zone (3 tokens).
  insert into public.students (student_code, full_name) values ('ZZSPD-01', 'Spend A') returning id into v_a;
  insert into public.students (student_code, full_name) values ('ZZSPD-02', 'Spend B') returning id into v_b;
  insert into public.kiosks (name, operator_id) values ('ZZ Spend Kiosk', v_zone) returning id into v_kz;
  insert into public.kiosks (name) values ('ZZ Spend Kiosk 2') returning id into v_ko;
  insert into public.kiosk_sessions (kiosk_id, student_id, started_at, ended_at, end_reason)
  values (v_kz, v_a, now() - interval '10 minutes', now(), 'logout');
  insert into public.calls (student_id, kiosk_id, call_type, status, connected_at, ended_at, tokens_charged, end_reason)
  values (v_a, v_kz, 'video', 'ended', now() - interval '3 minutes', now(), 6, 'hung_up'),
         (v_a, v_kz, 'video', 'ended', now() - interval '2 minutes', now(), 4, 'hung_up'),
         (v_b, v_ko, 'audio', 'ended', now() - interval '2 minutes', now(), 3, 'hung_up');

  perform set_config('role', 'authenticated', true);
  v1 := public.super_spend_per_student(v_today - 2, v_today);
  z  := public.super_spend_per_student(v_today - 2, v_today, array[v_zone]);
  reset role;

  -- 1. All zones, today: +13 tokens, +2 callers, +2 registered students; 3 days, last is today.
  t := v1->'per_day'->2;
  r := r || format(E'\n%s  all zones: 3 days, today +13 tokens, +2 callers, +2 students',
    case when json_array_length(v1->'per_day') = 3 and (t->>'day')::date = v_today
          and (t->>'tokens')::numeric - (v0->'per_day'->2->>'tokens')::numeric = 13
          and (t->>'callers')::int - (v0->'per_day'->2->>'callers')::int = 2
          and (t->>'registered')::int - (v0->'per_day'->2->>'registered')::int = 2
         then 'PASS' else 'FAIL' end);
  -- 2. A student added today doesn't count on yesterday.
  r := r || format(E'\n%s  yesterday: new students not counted',
    case when (v1->'per_day'->1->>'registered')::int = (v0->'per_day'->1->>'registered')::int then 'PASS' else 'FAIL' end);

  -- 3. The zone, today: only A's calls (10 tokens, 1 caller), 1 student (A logged in there); nothing on earlier days.
  t := z->'per_day'->2;
  r := r || format(E'\n%s  zone today: 10 tokens, 1 caller, 1 student (%s)',
    case when (t->>'tokens')::numeric = 10 and (t->>'callers')::int = 1 and (t->>'registered')::int = 1
         then 'PASS' else 'FAIL' end, t);
  r := r || format(E'\n%s  zone yesterday: 0 tokens, 0 students',
    case when (z->'per_day'->1->>'tokens')::numeric = 0 and (z->'per_day'->1->>'registered')::int = 0 then 'PASS' else 'FAIL' end);

  -- 4. Range rules and who may call it.
  perform set_config('role', 'authenticated', true);
  begin
    perform public.super_spend_per_student(v_today, v_today - 1);
    r := r || E'\nFAIL  start after end was ALLOWED';
  exception when others then
    r := r || format(E'\n%s  start after end refused', case when sqlerrm like 'The start date must be%' then 'PASS' else 'FAIL' end);
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_zone, 'role', 'authenticated')::text, true);
  begin
    perform public.super_spend_per_student(v_today, v_today);
    r := r || E'\nFAIL  zone was ALLOWED';
  exception when others then
    r := r || format(E'\n%s  zone refused', case when sqlerrm = 'Only super users can see insights.' then 'PASS' else 'FAIL' end);
  end;
  reset role;
  perform set_config('role', 'anon', true);
  begin
    perform public.super_spend_per_student(v_today, v_today);
    r := r || E'\nFAIL  anon was ALLOWED';
  exception when others then
    r := r || E'\nPASS  anon refused';
  end;
  reset role;

  raise exception 'TEST RESULT: %', r;
end $$;
