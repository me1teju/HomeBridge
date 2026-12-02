-- Student cards → balance log (owner, 2026-12-02, branch feature/nfc-cards)
--
-- NOT purely additive: needs the owner's OK. Card resets set balances to 0, and the existing
-- balance audit (20261120175529_balance_audit.sql) must recognise them, otherwise every reset
-- would show up as "unexplained" in the Super app's Balance check and as a mismatch in the
-- nightly check. Three existing objects get ONE addition each; everything they already do
-- stays exactly the same:
--   1. balance_changes reason list: + 'card_moved', 'card_replaced'
--   2. log_balance_change(): + the two reset functions (card_reset_moved, card_reset_replaced)
--   3. balance_mismatches(): + tokens removed by card resets (card_token_resets)
-- No rows are changed.

-- 1. Two more reasons (the old list is kept in full).
alter table public.balance_changes drop constraint balance_changes_reason_check;
alter table public.balance_changes add constraint balance_changes_reason_check
  check (reason in ('recharge', 'recharge_undo', 'contact_fee', 'contact_fee_undo',
                    'call_minute', 'student_deleted', 'unexplained',
                    'audit_start', 'accepted',
                    'card_moved', 'card_replaced'));

-- 2. Same as 20261120175529, plus card_reset_moved / card_reset_replaced.
create or replace function public.log_balance_change() returns trigger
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
    'function public\.(charge_due_minutes|delete_student|recharge_student|revert_recharge|set_student_contact|revert_contact_fee|card_reset_moved|card_reset_replaced)\(');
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
      when 'card_reset_moved'    then 'card_moved'
      when 'card_reset_replaced' then 'card_replaced'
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

-- 3. Same as 20261120175529, plus the card resets.
create or replace function public.balance_mismatches()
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
    union all
    select t.student_id, -t.tokens_removed from public.card_token_resets t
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
