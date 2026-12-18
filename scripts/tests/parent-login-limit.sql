-- Parent login limits checked and written down in one step (migration 20261216055123, security
-- audit run 2 lead 7): throttle_take() refuses at the limit and writes nothing then;
-- throttle_mark_ok() turns a try into a good one; both are server-only.
-- (That tries sent at the same moment queue behind each other's lock can't be shown inside one
--  transaction; it is checked by sending parallel requests to parent-login, see docs/decisions.md.)
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/parent-login-limit.sql
do $$
declare
  r     text := '';
  tag   text := 'zz-test-' || gen_random_uuid();
  kIp   text := 'parent-ip:' || tag;
  kPh   text := 'parent-phone:' || tag;
  v_ids bigint[];
  v_ok  integer := 0;
  v_n   integer;
begin
  -- 1. Ten failed tries for one phone (limit 10 failed): all ten are let through and written down.
  for i in 1 .. 10 loop
    v_ids := public.throttle_take(array[kIp, kPh], array[60, 10], array[false, true], interval '15 minutes');
    if v_ids is not null and cardinality(v_ids) = 2 then v_ok := v_ok + 1; end if;
  end loop;
  select count(*) into v_n from public.login_attempts where key = kPh and not ok;
  r := r || format(E'\n%s 10 tries under the limit are let through (%s) and written down as failed (%s)',
    case when v_ok = 10 and v_n = 10 then 'PASS' else 'FAIL' end, v_ok, v_n);

  -- 2. The 11th is refused, and nothing is written for it.
  v_ids := public.throttle_take(array[kIp, kPh], array[60, 10], array[false, true], interval '15 minutes');
  select count(*) into v_n from public.login_attempts where key in (kIp, kPh);
  r := r || format(E'\n%s 11th try refused (%s) and not written down (rows %s, expected 20)',
    case when v_ids is null and v_n = 20 then 'PASS' else 'FAIL' end, coalesce(v_ids::text, 'null'), v_n);

  -- 3. A try that worked is marked OK and stops counting as a failed guess.
  update public.login_attempts set at = at - interval '1 hour' where key = kPh;  -- old fails expire
  v_ids := public.throttle_take(array[kIp, kPh], array[60, 10], array[false, true], interval '15 minutes');
  perform public.throttle_mark_ok(v_ids);
  select count(*) into v_n from public.login_attempts where id = any(v_ids) and ok;
  r := r || format(E'\n%s a good login is marked OK (%s of 2 rows)', case when v_n = 2 then 'PASS' else 'FAIL' end, v_n);

  -- 4. The per-network limit counts every try, good or failed (11 rows: 10 failed + 1 good).
  v_ids := public.throttle_take(array[kIp], array[11], array[false], interval '15 minutes');
  r := r || format(E'\n%s the all-tries limit counts good tries too (refused at 11: %s)',
    case when v_ids is null then 'PASS' else 'FAIL' end, coalesce(v_ids::text, 'null'));

  -- 5. Bad input is refused.
  begin
    perform public.throttle_take(array[kIp, kPh], array[60], array[false, true], interval '15 minutes');
    r := r || E'\nFAIL mismatched lists accepted';
  exception when others then
    r := r || E'\nPASS mismatched lists refused';
  end;

  -- 6. Rights: server-only.
  r := r || format(E'\n%s throttle_take / throttle_mark_ok are server-only',
    case when not has_function_privilege('anon', 'public.throttle_take(text[], integer[], boolean[], interval)', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.throttle_take(text[], integer[], boolean[], interval)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.throttle_mark_ok(bigint[])', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.throttle_mark_ok(bigint[])', 'EXECUTE')
          and has_function_privilege('service_role', 'public.throttle_take(text[], integer[], boolean[], interval)', 'EXECUTE')
          and has_function_privilege('service_role', 'public.throttle_mark_ok(bigint[])', 'EXECUTE')
         then 'PASS' else 'FAIL' end);

  raise exception 'TEST RESULT: % passed, % failed%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    r;
end;
$$;
