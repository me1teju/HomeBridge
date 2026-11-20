-- Balance audit (2026-11-20, owner): catch token changes that don't follow the rules.
--
-- 1. balance_changes: an append-only log of EVERY change to students.balance, written by a
--    trigger, so nothing (app, server bug, Supabase dashboard, SQL script) can change a balance
--    without leaving a row. The trigger looks at Postgres's own call stack (PG_CONTEXT) to see
--    which function made the change. Only these six are approved:
--        recharge_student → recharge          revert_recharge    → recharge_undo
--        set_student_contact → contact_fee    revert_contact_fee → contact_fee_undo
--        charge_due_minutes → call_minute     delete_student     → student_deleted
--    Anything else is logged as 'unexplained'. A NEW server function that changes balances
--    must be added to log_balance_change(), or its changes will show up as unexplained.
-- 2. Deleting a student (balance → 0) is now recorded ('student_deleted', the tokens cleared).
-- 3. Balance check: for every student,
--        balance = recharges − undone recharges − contact fees + refunded fees − call minutes
--                  + (log rows 'audit_start', 'student_deleted', 'accepted')
--    balance_check_run() stores the result in balance_checks; it runs every night (02:30 India
--    time) and when a super user taps "Check now". A difference is cleared only by a super user
--    accepting it with a written reason ('accepted' row); the balance itself is never changed.
-- 4. Differences that existed before today are recorded once as 'audit_start' rows (found on
--    2026-11-20: TEST-001 −61.5 set by hand on 17 Nov while testing; 5 deleted students whose
--    balance was cleared without a record), so the check starts clean.

create table public.balance_changes (
  id           bigint generated always as identity primary key,
  student_id   uuid not null references public.students (id),
  student_code text not null,
  old_balance  numeric not null,
  new_balance  numeric not null,
  delta        numeric not null,
  reason       text not null check (reason in ('recharge', 'recharge_undo', 'contact_fee', 'contact_fee_undo',
                                               'call_minute', 'student_deleted', 'unexplained',
                                               'audit_start', 'accepted')),
  via          text,          -- the approved function, or the database user / app for 'unexplained'
  auth_uid     uuid,          -- the logged-in user, if any
  staff_name   text,          -- for 'accepted': the super user who accepted it
  note         text,
  created_at   timestamptz not null default now()
);
create index balance_changes_student on public.balance_changes (student_id, created_at desc);
create index balance_changes_reason on public.balance_changes (reason, created_at desc);

alter table public.balance_changes enable row level security;
revoke insert, update, delete on public.balance_changes from anon, authenticated;
create policy "Super users read the balance log" on public.balance_changes
  for select to authenticated using (public.is_super_user());

-- Log rows never change.
create function public.balance_changes_frozen() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'Balance log rows can''t be changed or deleted.';
end;
$$;
create trigger balance_changes_frozen
  before update or delete on public.balance_changes
  for each row execute function public.balance_changes_frozen();

-- Faster per-student sums of call minutes.
create index if not exists call_charges_call on public.call_charges (call_id);

-- ── The trigger on students.balance ──
create function public.log_balance_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_ctx text;
  v_fn  text;
begin
  if new.balance is not distinct from old.balance then
    return null;
  end if;
  get diagnostics v_ctx = pg_context;
  v_fn := substring(v_ctx from
    'function public\.(charge_due_minutes|delete_student|recharge_student|revert_recharge|set_student_contact|revert_contact_fee)\(');
  insert into public.balance_changes
    (student_id, student_code, old_balance, new_balance, delta, reason, via, auth_uid)
  values (
    new.id, new.student_code, old.balance, new.balance, new.balance - old.balance,
    case v_fn
      when 'charge_due_minutes'  then 'call_minute'
      when 'delete_student'      then 'student_deleted'
      when 'recharge_student'    then 'recharge'
      when 'revert_recharge'     then 'recharge_undo'
      when 'set_student_contact' then 'contact_fee'
      when 'revert_contact_fee'  then 'contact_fee_undo'
      else 'unexplained'
    end,
    coalesce(v_fn, left(format('db user %s, app %s', current_user,
                               coalesce(nullif(current_setting('application_name', true), ''), '?')), 200)),
    auth.uid()
  );
  return null;
exception when others then
  -- Never let logging break a recharge or call billing; the nightly balance check
  -- (which doesn't depend on this log) would still find any difference.
  raise warning 'balance log failed for student %: %', new.id, sqlerrm;
  return null;
end;
$$;
revoke execute on function public.log_balance_change() from public, anon, authenticated;

create trigger students_balance_log
  after update of balance on public.students
  for each row execute function public.log_balance_change();

-- ── The check ──
-- Every student whose balance differs from what the logs add up to.
create function public.balance_mismatches()
returns table (student_id uuid, student_code text, full_name text, deleted boolean,
               balance numeric, expected numeric, diff numeric, last_unexplained_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with m as (
    select r.student_id, r.amount::numeric as a from public.recharges r
    union all
    select r.student_id, -x.amount from public.recharge_reversals x join public.recharges r on r.id = x.recharge_id
    union all
    select f.student_id, -f.amount from public.contact_fees f
    union all
    select f.student_id, x.amount from public.contact_fee_reversals x join public.contact_fees f on f.id = x.fee_id
    union all
    select c.student_id, -cc.tokens from public.call_charges cc join public.calls c on c.id = cc.call_id
    union all
    select b.student_id, b.delta from public.balance_changes b
     where b.reason in ('audit_start', 'student_deleted', 'accepted')
  ),
  sums as (select m.student_id, sum(m.a) as expected from m group by m.student_id)
  select s.id, s.student_code, s.full_name, s.deleted_at is not null, s.balance,
         coalesce(x.expected, 0), s.balance - coalesce(x.expected, 0),
         (select max(b.created_at) from public.balance_changes b
           where b.student_id = s.id and b.reason = 'unexplained')
    from public.students s
    left join sums x on x.student_id = s.id
   where s.balance <> coalesce(x.expected, 0);
$$;
revoke execute on function public.balance_mismatches() from public, anon, authenticated;

create table public.balance_checks (
  id               bigint generated always as identity primary key,
  ran_at           timestamptz not null default now(),
  students_checked integer not null,
  mismatches       integer not null,
  details          jsonb not null default '[]'::jsonb,  -- one object per student that doesn't match
  run_by           text not null default 'nightly'      -- 'nightly' or the super user's name
);
alter table public.balance_checks enable row level security;
revoke insert, update, delete on public.balance_checks from anon, authenticated;
create policy "Super users read balance checks" on public.balance_checks
  for select to authenticated using (public.is_super_user());

create function public.balance_check_run(p_run_by text default 'nightly')
returns public.balance_checks
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.balance_checks;
begin
  insert into public.balance_checks (students_checked, mismatches, details, run_by)
  select (select count(*) from public.students),
         count(*),
         coalesce(jsonb_agg(jsonb_build_object(
           'student_id', m.student_id, 'student_code', m.student_code, 'full_name', m.full_name,
           'deleted', m.deleted, 'balance', m.balance, 'expected', m.expected, 'diff', m.diff,
           'last_unexplained_at', m.last_unexplained_at) order by m.student_code), '[]'::jsonb),
         coalesce(p_run_by, 'nightly')
    from public.balance_mismatches() m
  returning * into v_row;
  return v_row;
end;
$$;
revoke execute on function public.balance_check_run(text) from public, anon, authenticated;

-- Super app: the latest check + unexplained changes since then (those appear at once,
-- without waiting for the next check).
create function public.super_balance_status()
returns json
language plpgsql stable security definer set search_path = '' as $$
declare
  v_last public.balance_checks;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can see the balance check.';
  end if;
  select * into v_last from public.balance_checks order by ran_at desc limit 1;
  return json_build_object(
    'last_check', case when v_last.id is null then null else row_to_json(v_last) end,
    'unexplained_since_check', (
      select count(*) from public.balance_changes b
       where b.reason = 'unexplained' and b.created_at > coalesce(v_last.ran_at, '-infinity'::timestamptz)),
    'recent_unexplained', (
      select coalesce(json_agg(r order by r.created_at desc), '[]'::json) from (
        select b.id, b.student_id, b.student_code, b.old_balance, b.new_balance, b.delta, b.via, b.created_at
          from public.balance_changes b
         where b.reason = 'unexplained'
         order by b.created_at desc limit 20) r)
  );
end;
$$;
revoke execute on function public.super_balance_status() from public, anon;
grant execute on function public.super_balance_status() to authenticated;

create function public.super_run_balance_check()
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_name text;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can run the balance check.';
  end if;
  select full_name into v_name from public.staff where id = auth.uid();
  perform public.balance_check_run(coalesce(v_name, 'super user'));
  return public.super_balance_status();
end;
$$;
revoke execute on function public.super_run_balance_check() from public, anon;
grant execute on function public.super_run_balance_check() to authenticated;

-- A super user has looked into a difference and accepts it (e.g. "set by hand while testing").
-- Writes an 'accepted' log row for the current difference; the balance itself stays as it is.
create function public.super_accept_balance_difference(p_student_id uuid, p_note text)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_m    record;
  v_name text;
  v_note text := trim(coalesce(p_note, ''));
begin
  if not public.is_super_user() then
    raise exception 'Only super users can accept a balance difference.';
  end if;
  if length(v_note) < 5 then
    raise exception 'Please write a short reason (at least 5 letters), e.g. "Set by hand while testing".';
  end if;
  select * into v_m from public.balance_mismatches() m where m.student_id = p_student_id;
  if not found then
    raise exception 'This student''s balance already matches. Nothing to accept.';
  end if;
  select full_name into v_name from public.staff where id = auth.uid();
  insert into public.balance_changes
    (student_id, student_code, old_balance, new_balance, delta, reason, via, auth_uid, staff_name, note)
  values (v_m.student_id, v_m.student_code, v_m.balance, v_m.balance, v_m.diff, 'accepted',
          'super_accept_balance_difference', auth.uid(), v_name, v_note);
  perform public.balance_check_run(coalesce(v_name, 'super user'));
  return public.super_balance_status();
end;
$$;
revoke execute on function public.super_accept_balance_difference(uuid, text) from public, anon;
grant execute on function public.super_accept_balance_difference(uuid, text) to authenticated;

-- ── Start clean: record the differences that already exist, then run the first check ──
insert into public.balance_changes (student_id, student_code, old_balance, new_balance, delta, reason, via, note)
select m.student_id, m.student_code, m.balance, m.balance, m.diff, 'audit_start', 'migration balance_audit',
       case when m.deleted
            then 'Difference when the balance check started (2026-11-20): balance cleared when the student was deleted, before deletions were recorded.'
            else 'Difference when the balance check started (2026-11-20): balance changed outside the app (e.g. set by hand while testing).'
       end
  from public.balance_mismatches() m;

select public.balance_check_run('first check (migration)');

-- Every night at 02:30 India time (21:00 UTC).
select cron.schedule('balance-check', '0 21 * * *', 'select public.balance_check_run()');
