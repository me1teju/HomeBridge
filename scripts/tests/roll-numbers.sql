-- Roll number maker (step 2 of roll numbers, 2026-12-17). Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/roll-numbers.sql
do $$
declare
  r      text := '';
  v_a    uuid := gen_random_uuid();   -- campus QQX01
  v_b    uuid := gen_random_uuid();   -- campus QQY01
  v_old  uuid := gen_random_uuid();   -- old-style campus
  v_yy   text := public.academic_year_digits(now());
  v_super uuid := (select id from public.staff where role = 'super_user' and is_active and deleted_at is null limit 1);
  v_txt  text;
  v_txt2 text;
  t      record;
begin
  -- 1. Academic year: 1 May to 30 April, India time.
  for t in select * from (values
      ('2026-04-30 23:59:00+05:30'::timestamptz, '25'),
      ('2026-05-01 00:00:00+05:30'::timestamptz, '26'),
      ('2026-04-30 18:30:00+00'::timestamptz,    '26'),   -- = 1 May 00:00 in India
      ('2026-04-30 18:29:00+00'::timestamptz,    '25'),   -- = 30 April 23:59 in India
      ('2026-12-17 12:00:00+05:30'::timestamptz, '26'),
      ('2027-01-01 00:10:00+05:30'::timestamptz, '26'),   -- still 31 Dec in UTC
      ('2027-03-31 12:00:00+05:30'::timestamptz, '26'),
      ('2027-05-01 09:00:00+05:30'::timestamptz, '27'),
      ('2099-06-01 09:00:00+05:30'::timestamptz, '99'),
      ('2100-02-01 09:00:00+05:30'::timestamptz, '99'),
      ('2100-05-01 09:00:00+05:30'::timestamptz, '00')
    ) as x(at, want) loop
    v_txt := public.academic_year_digits(t.at);
    r := r || format(E'\n%s  %s → %s', case when v_txt = t.want then 'PASS' else 'FAIL (want ' || t.want || ')' end,
                     to_char(t.at at time zone 'Asia/Kolkata', 'DD Mon YYYY HH24:MI'), v_txt);
  end loop;

  -- Throwaway campuses.
  insert into auth.users (id, email, aud, role)
  select u, 'zone-' || u || '@zones.homebridge.invalid', 'authenticated', 'authenticated'
    from unnest(array[v_a, v_b, v_old]) as u;
  insert into public.staff (id, full_name, role, login_id, is_active) values
    (v_a, 'Test A', 'operator', 'QQX01', true),
    (v_b, 'Test B', 'operator', 'QQY01', true),
    (v_old, 'Test old', 'operator', 'ZZTEST-95', true);

  -- 2. First numbers count up from 0001, per campus.
  v_txt := public.next_roll_number(v_a);
  r := r || format(E'\n%s  first number at QQX01: %s', case when v_txt = 'QQX01' || v_yy || '0001' then 'PASS' else 'FAIL' end, v_txt);
  v_txt := public.next_roll_number(v_a);
  r := r || format(E'\n%s  second number at QQX01: %s', case when v_txt = 'QQX01' || v_yy || '0002' then 'PASS' else 'FAIL' end, v_txt);
  v_txt := public.next_roll_number(v_b);
  r := r || format(E'\n%s  other campus starts at 0001: %s', case when v_txt = 'QQY01' || v_yy || '0001' then 'PASS' else 'FAIL' end, v_txt);
  r := r || format(E'\n%s  length is 11', case when length(v_txt) = 11 then 'PASS' else 'FAIL' end);

  -- 3. A number already used by a student (even a deleted one) is skipped.
  insert into public.students (student_code, full_name, zone_id, deleted_at)
  values ('QQX01' || v_yy || '0003', 'Old deleted', v_a, now());
  v_txt := public.next_roll_number(v_a);
  r := r || format(E'\n%s  used number skipped: %s', case when v_txt = 'QQX01' || v_yy || '0004' then 'PASS' else 'FAIL' end, v_txt);

  -- 4. Old-style campus refused.
  begin
    v_txt := public.next_roll_number(v_old);
    r := r || E'\nFAIL  old-style campus got a number';
  exception when others then
    r := r || case when sqlerrm like '%old-style Campus ID%' then E'\nPASS  old-style campus refused'
                   else format(E'\nFAIL  old-style: %s', sqlerrm) end;
  end;

  -- 5. 9999 is the last one; after that, refused.
  update public.roll_counters set last_number = 9998 where campus_code = 'QQX01' and ac_year = v_yy;
  v_txt := public.next_roll_number(v_a);
  r := r || format(E'\n%s  last number: %s', case when v_txt = 'QQX01' || v_yy || '9999' then 'PASS' else 'FAIL' end, v_txt);
  begin
    v_txt := public.next_roll_number(v_a);
    r := r || format(E'\nFAIL  got a number after 9999: %s', v_txt);
  exception when others then
    r := r || case when sqlerrm like '%used all 9999%' then E'\nPASS  refused after 9999'
                   else format(E'\nFAIL  after 9999: %s', sqlerrm) end;
  end;

  -- 6. A failed save gives its number back (no gaps).
  begin
    v_txt := public.next_roll_number(v_b);   -- would be 0002
    raise exception 'pretend the save failed';
  exception when others then null;
  end;
  v_txt2 := public.next_roll_number(v_b);
  r := r || format(E'\n%s  failed save gives number back: %s', case when v_txt2 = 'QQY01' || v_yy || '0002' then 'PASS' else 'FAIL' end, v_txt2);

  -- 7. Apps can't call it or change the counters (campus team and super user).
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  begin
    v_txt := public.next_roll_number(v_a);
    r := r || E'\nFAIL  campus team called next_roll_number';
  exception when others then
    r := r || E'\nPASS  campus team can''t call next_roll_number';
  end;
  begin
    update public.roll_counters set last_number = 0;
    r := r || E'\nFAIL  campus team changed counters';
  exception when others then
    r := r || E'\nPASS  campus team can''t change counters';
  end;
  select count(*)::text into v_txt from public.roll_counters;
  r := r || format(E'\n%s  campus team sees no counters (%s)', case when v_txt = '0' then 'PASS' else 'FAIL' end, v_txt);
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin
    v_txt := public.next_roll_number(v_a);
    r := r || E'\nFAIL  super user called next_roll_number';
  exception when others then
    r := r || E'\nPASS  super user can''t call next_roll_number';
  end;
  select count(*)::text into v_txt from public.roll_counters where campus_code in ('QQX01', 'QQY01');
  r := r || format(E'\n%s  super user can read counters (%s)', case when v_txt = '2' then 'PASS' else 'FAIL' end, v_txt);
  reset role;

  raise exception 'TEST RESULT: %', r;
end;
$$;
