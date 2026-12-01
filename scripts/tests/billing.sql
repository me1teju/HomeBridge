-- Billing rules test (CLAUDE.md section 5). Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/billing.sql
-- The "error" at the end is on purpose: it carries the results out and undoes every change.
do $$
declare
  r text := '';
  v_student uuid;
  v_call uuid;
  v_at timestamptz := now() - interval '1 hour';
  v_tokens numeric;
  v_bal numeric;
  v_status text;
  v_ok boolean;
  c record;
begin
  insert into public.students (student_code, full_name)
  values ('ZZBILL-01', 'Billing Test') returning id into v_student;
  update public.students set balance = 1000 where id = v_student;

  -- 1. The billing table: type, connected seconds, expected tokens.
  for c in select * from (values
      ('video', 60, 2.5), ('video', 61, 5.0), ('video', 330, 15.0),
      ('audio', 60, 2.0), ('audio', 61, 4.0), ('audio', 330, 12.0),
      ('video', 1, 2.5), ('audio', 120, 4.0), ('audio', 121, 6.0)
    ) t(call_type, secs, expected)
  loop
    insert into public.calls (student_id, call_type, status, connected_at)
    values (v_student, c.call_type, 'connected', v_at) returning id into v_call;
    insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, meter_started_at)
    values (v_call, 1, '9999999999', 'joined', v_at, v_at);  -- the parent's meter starts when they join
    perform public.charge_due_minutes(v_call, v_at + make_interval(secs => c.secs));
    select tokens_charged into v_tokens from public.calls where id = v_call;
    r := r || format(E'\n%s  %s %s:%s -> %s tokens (expected %s)',
      case when v_tokens = c.expected then 'PASS' else 'FAIL' end,
      c.call_type, c.secs / 60, lpad((c.secs % 60)::text, 2, '0'), v_tokens, c.expected);
    if c.secs <> 121 then  -- one open call per student: close it (the last one is reused below)
      update public.calls set status = 'ended', ended_at = now() where id = v_call;
    end if;
  end loop;

  -- 2. Charging twice for the same moment must not charge again.
  perform public.charge_due_minutes(v_call, v_at + interval '121 seconds');
  select tokens_charged into v_tokens from public.calls where id = v_call;
  r := r || format(E'\n%s  charging the same minute again adds nothing (%s tokens)',
    case when v_tokens = 6 then 'PASS' else 'FAIL' end, v_tokens);
  update public.calls set status = 'ended', ended_at = now() where id = v_call;

  -- 3. Nobody joined: nothing charged.
  insert into public.calls (student_id, call_type, status)
  values (v_student, 'video', 'ringing') returning id into v_call;
  perform public.charge_due_minutes(v_call, now());
  select tokens_charged into v_tokens from public.calls where id = v_call;
  r := r || format(E'\n%s  ringing call (nobody joined) costs %s tokens',
    case when coalesce(v_tokens, 0) = 0 then 'PASS' else 'FAIL' end, coalesce(v_tokens, 0));
  update public.calls set status = 'missed', ended_at = now() where id = v_call;

  -- 4. Balance runs out: 5 tokens, video call 5 minutes long.
  --    Minutes 1 and 2 are paid (5 -> 2.5 -> 0); minute 3 can't be paid.
  update public.students set balance = 5 where id = v_student;
  insert into public.calls (student_id, call_type, status, connected_at)
  values (v_student, 'video', 'connected', now() - interval '5 minutes') returning id into v_call;
  insert into public.call_participants (call_id, contact_slot, phone, outcome, joined_at, meter_started_at)
  values (v_call, 1, '9999999999', 'joined', now() - interval '5 minutes', now() - interval '5 minutes');
  v_ok := public.charge_due_minutes(v_call, now());
  select balance into v_bal from public.students where id = v_student;
  r := r || format(E'\n%s  out of tokens: charging stops (returned %s), balance %s, never below 0',
    case when v_ok = false and v_bal = 0 then 'PASS' else 'FAIL' end, v_ok, v_bal);

  -- 5. The 5-second timer job ends that call.
  perform public.bill_all_calls();
  select status, tokens_charged into v_status, v_tokens from public.calls where id = v_call;
  r := r || format(E'\n%s  billing job ends the unpaid call (status %s, %s tokens charged)',
    case when v_status = 'ended' and v_tokens = 5 then 'PASS' else 'FAIL' end, v_status, v_tokens);

  -- 6. Each charge is written as its own row (minute 1, 2, ...).
  select count(*) into v_tokens from public.call_charges where call_id = v_call;
  r := r || format(E'\n%s  %s charge rows for that call (expected 2)',
    case when v_tokens = 2 then 'PASS' else 'FAIL' end, v_tokens);

  raise exception 'TEST RESULT: %', r;
end $$;
