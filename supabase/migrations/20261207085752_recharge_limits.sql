-- Daily recharge limits per campus (owner, 2026-12-07).
--
-- Every campus may recharge only so many tokens a day (India time, midnight to midnight).
-- Two limits, the same for every campus, set by super users in the Super app:
--   1. notify_at: when a campus's total for today reaches it, super users get an alert
--      (Super app Home). The recharge still goes through.
--   2. stop_at:   a recharge that would take today's total ABOVE it is refused, whole
--      (never partly). Super users get a "paused" alert and can allow more; once allowed,
--      that campus has no cap for the rest of the day.
-- Owner's choices: undone recharges don't count; super users' own recharges don't count and
-- are never refused; a new day starts fresh at midnight India time.
--
-- Why a new function for the Campus app (campus_recharge_by_card): a refused recharge has to
-- SAVE the "paused" alert. A raise exception would undo that insert, so the new function
-- answers {ok: false, message} instead of raising. recharge_student() itself also refuses
-- (with a raise), so old Campus builds and any other route are still stopped, only without
-- the alert.
--
-- To undo: drop the new function campus_recharge_by_card, the super_* functions below and
-- the three tables; put back recharge_student() from 20261206062428_security_audit_round2.sql.

-- ---------------------------------------------------------------------
-- 1. The two limits (one row) and a log of every change to them
-- ---------------------------------------------------------------------
create table public.recharge_limits (
  id              boolean primary key default true check (id),   -- only one row can exist
  notify_at       integer not null check (notify_at > 0),
  stop_at         integer not null check (stop_at > 0),
  updated_at      timestamptz not null default now(),
  updated_by      uuid,
  updated_by_name text,
  check (notify_at < stop_at)
);
-- Starting values (owner can change them in the Super app). Test campuses so far recharged
-- at most 900 tokens in a day.
insert into public.recharge_limits (notify_at, stop_at) values (5000, 10000);

create table public.recharge_limit_changes (
  id          bigint generated always as identity primary key,
  old_notify  integer not null,
  old_stop    integer not null,
  new_notify  integer not null,
  new_stop    integer not null,
  staff_id    uuid,
  staff_name  text not null,
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2. Alerts for super users
--    'notify'  = the campus reached the first limit today (one per campus per day, or again
--                if the limit was raised and the campus reaches the new one).
--    'stopped' = a recharge was refused at the second limit (one row per campus per day;
--                more refused tries add to refused_count). Unlocking it lifts the cap for
--                the rest of that day.
--    Names are copied in, so the alert stays readable after the campus is renamed.
-- ---------------------------------------------------------------------
create table public.recharge_limit_alerts (
  id                  bigint generated always as identity primary key,
  zone_id             uuid not null,
  zone_login_id       text,
  zone_name           text not null,
  day                 date not null,                -- India date
  kind                text not null check (kind in ('notify', 'stopped')),
  limit_value         integer not null,             -- the limit that was reached
  total_today         integer not null,             -- campus total when it happened
  refused_count       integer not null default 0,   -- 'stopped' only
  last_refused_amount integer,                      -- 'stopped' only
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unlocked_at         timestamptz,                  -- 'stopped' only: more allowed today
  unlocked_by         uuid,
  unlocked_by_name    text,
  dismissed_at        timestamptz,                  -- hidden from Super Home
  dismissed_by        uuid,
  dismissed_by_name   text
);
create unique index recharge_limit_alerts_one_stop on public.recharge_limit_alerts (zone_id, day)
  where kind = 'stopped';
create index recharge_limit_alerts_zone_day on public.recharge_limit_alerts (zone_id, day);

-- Today's total per campus is a sum over this campus's recharges since midnight.
create index if not exists recharges_staff_created on public.recharges (staff_id, created_at);

-- Super users read all three; nobody writes directly (only the functions below).
alter table public.recharge_limits        enable row level security;
alter table public.recharge_limit_changes enable row level security;
alter table public.recharge_limit_alerts  enable row level security;
revoke all on public.recharge_limits, public.recharge_limit_changes, public.recharge_limit_alerts
  from anon, authenticated;
grant select on public.recharge_limits, public.recharge_limit_changes, public.recharge_limit_alerts
  to authenticated;
create policy "recharge limits read" on public.recharge_limits for select to authenticated
  using (public.is_super_user());
create policy "recharge limit changes read" on public.recharge_limit_changes for select to authenticated
  using (public.is_super_user());
create policy "recharge limit alerts read" on public.recharge_limit_alerts for select to authenticated
  using (public.is_super_user());

-- ---------------------------------------------------------------------
-- 3. Helpers (server only)
-- ---------------------------------------------------------------------
-- Today's date and its midnight, in India time.
create function public.india_today() returns date
language sql stable set search_path = '' as $$
  select (now() at time zone 'Asia/Kolkata')::date;
$$;

-- Tokens this campus recharged today, not counting undone recharges (owner's choice).
-- Super users' recharges have their own staff_id, so they never count here.
create function public.campus_recharged_today(p_zone_id uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(r.amount), 0)::integer
    from public.recharges r
   where r.staff_id = p_zone_id
     and r.created_at >= (public.india_today()::timestamp at time zone 'Asia/Kolkata')
     and not exists (select 1 from public.recharge_reversals v where v.recharge_id = r.id);
$$;

-- Has a super user allowed more for this campus today?
create function public.campus_unlocked_today(p_zone_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.recharge_limit_alerts
                  where zone_id = p_zone_id and day = public.india_today()
                    and kind = 'stopped' and unlocked_at is not null);
$$;

-- One limit check at a time per campus: two phones on the same Campus ID recharging at the
-- same moment can't both slip past the limit. Held until the recharge is saved.
create function public.lock_campus_recharges(p_zone_id uuid) returns void
language sql volatile set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('recharge-limit:' || p_zone_id::text, 0));
$$;

-- Would this recharge be refused? (Takes the lock above first.)
create function public.campus_recharge_refused(p_zone_id uuid, p_amount integer) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.lock_campus_recharges(p_zone_id);
  return public.campus_recharged_today(p_zone_id) + p_amount
           > (select stop_at from public.recharge_limits)
     and not public.campus_unlocked_today(p_zone_id);
end;
$$;

-- After a campus recharge: alert super users if today's total reached the first limit and
-- today has no alert yet for this limit or a higher one. So after the limit is RAISED the
-- campus is alerted again when it reaches the new value; after it is lowered, not twice.
create function public.campus_recharge_notify(p_zone public.staff, p_total integer) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_notify integer := (select notify_at from public.recharge_limits);
begin
  if p_total < v_notify then
    return;
  end if;
  if exists (select 1 from public.recharge_limit_alerts
              where zone_id = p_zone.id and day = public.india_today()
                and kind = 'notify' and limit_value >= v_notify) then
    return;
  end if;
  insert into public.recharge_limit_alerts
    (zone_id, zone_login_id, zone_name, day, kind, limit_value, total_today)
  values (p_zone.id, p_zone.login_id, p_zone.full_name, public.india_today(), 'notify', v_notify, p_total);
end;
$$;

revoke execute on function public.india_today() from public, anon, authenticated;
revoke execute on function public.campus_recharged_today(uuid) from public, anon, authenticated;
revoke execute on function public.campus_unlocked_today(uuid) from public, anon, authenticated;
revoke execute on function public.lock_campus_recharges(uuid) from public, anon, authenticated;
revoke execute on function public.campus_recharge_refused(uuid, integer) from public, anon, authenticated;
revoke execute on function public.campus_recharge_notify(public.staff, integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. recharge_student(): same as before (20261206062428), plus the limit check for campuses
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.recharge_student(p_student_code text, p_amount integer)
 RETURNS recharges
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_staff   public.staff;
  v_student public.students;
  v_row     public.recharges;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active
                                    and (role <> 'super_user' or public.staff_mfa_ok());
  if not found then
    raise exception 'Only admins and operators can recharge';
  end if;
  if p_amount is null or p_amount not in (50, 100, 200) then
    raise exception 'Recharge amount must be 50, 100 or 200';
  end if;

  -- Daily limit (2026-12-07): campuses only; super users are never refused.
  if v_staff.role = 'operator' and public.campus_recharge_refused(v_staff.id, p_amount) then
    raise exception 'Your campus has reached today''s recharge limit. A super user must allow more recharges.';
  end if;

  select * into v_student from public.students
   where upper(student_code) = upper(trim(p_student_code)) and deleted_at is null
     and (v_staff.role = 'super_user' or zone_id = v_staff.id)
   for update;
  if not found then
    raise exception 'Student ID not found in your campus';
  end if;

  update public.students
     set balance = balance + p_amount,
         -- balance is back above the warning level, so the next drop can alert again
         low_balance_alert_sent = case when balance + p_amount >= 20 then false
                                       else low_balance_alert_sent end
   where id = v_student.id
  returning * into v_student;

  insert into public.recharges (student_id, student_code, staff_id, staff_name, amount, new_balance)
  values (v_student.id, v_student.student_code, v_staff.id, v_staff.full_name, p_amount, v_student.balance)
  returning * into v_row;

  -- First limit reached? Tell super users (the recharge stays).
  if v_staff.role = 'operator' then
    perform public.campus_recharge_notify(v_staff, public.campus_recharged_today(v_staff.id));
  end if;
  return v_row;
end;
$function$
;

-- ---------------------------------------------------------------------
-- 5. campus_recharge_by_card(): what the Campus app calls from now on
--    Same as recharge_student_by_card(), but a refusal at the daily limit is ANSWERED
--    (ok = false) instead of raised, so the "paused" alert for super users is kept.
--    Card / student / amount problems still raise their usual messages.
--    Answer: {"ok": true, "recharge": <recharges row>} or {"ok": false, "message": "..."}
-- ---------------------------------------------------------------------
create function public.campus_recharge_by_card(p_student_id uuid, p_uid text, p_amount integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_caller public.staff := public.card_caller();
  v_total  integer;
begin
  if v_caller.role = 'operator' and p_amount in (50, 100, 200)
     and public.campus_recharge_refused(v_caller.id, p_amount) then
    v_total := public.campus_recharged_today(v_caller.id);
    insert into public.recharge_limit_alerts
      (zone_id, zone_login_id, zone_name, day, kind, limit_value, total_today,
       refused_count, last_refused_amount)
    values (v_caller.id, v_caller.login_id, v_caller.full_name, public.india_today(), 'stopped',
            (select stop_at from public.recharge_limits), v_total, 1, p_amount)
    on conflict (zone_id, day) where kind = 'stopped' do update
       set refused_count       = public.recharge_limit_alerts.refused_count + 1,
           last_refused_amount = excluded.last_refused_amount,
           total_today         = excluded.total_today,
           limit_value         = excluded.limit_value,
           updated_at          = now();
    return jsonb_build_object('ok', false, 'message',
      'Your campus has reached today''s recharge limit. A super user has been told and can allow more. '
      || 'Please don''t take cash for recharges until then.');
  end if;

  return jsonb_build_object('ok', true,
    'recharge', to_jsonb(public.recharge_student_by_card(p_student_id, p_uid, p_amount)));
end;
$$;
revoke execute on function public.campus_recharge_by_card(uuid, text, integer) from public, anon;
grant execute on function public.campus_recharge_by_card(uuid, text, integer) to authenticated;

-- ---------------------------------------------------------------------
-- 6. Super app functions
-- ---------------------------------------------------------------------
-- Change the two limits (same for every campus). Logged in recharge_limit_changes.
create function public.super_set_recharge_limits(p_notify_at integer, p_stop_at integer)
returns public.recharge_limits
language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.staff;
  v_old public.recharge_limits;
  v_new public.recharge_limits;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can change recharge limits';
  end if;
  select * into v_me from public.staff where id = auth.uid();
  if p_notify_at is null or p_stop_at is null or p_notify_at < 1 or p_stop_at < 1 then
    raise exception 'Enter both limits as whole numbers above 0';
  end if;
  if p_stop_at > 10000000 then
    raise exception 'The limit can be at most 1,00,00,000 tokens';
  end if;
  if p_notify_at >= p_stop_at then
    raise exception 'The alert limit must be lower than the stop limit';
  end if;

  select * into v_old from public.recharge_limits for update;
  update public.recharge_limits
     set notify_at = p_notify_at, stop_at = p_stop_at, updated_at = now(),
         updated_by = v_me.id, updated_by_name = v_me.full_name
  returning * into v_new;
  if v_old.notify_at <> p_notify_at or v_old.stop_at <> p_stop_at then
    insert into public.recharge_limit_changes (old_notify, old_stop, new_notify, new_stop, staff_id, staff_name)
    values (v_old.notify_at, v_old.stop_at, p_notify_at, p_stop_at, v_me.id, v_me.full_name);
  end if;
  return v_new;
end;
$$;

-- Allow a paused campus to recharge again: no cap for the rest of today (owner's choice).
create function public.super_unlock_campus_recharges(p_alert_id bigint)
returns public.recharge_limit_alerts
language plpgsql security definer set search_path = '' as $$
declare
  v_me    public.staff;
  v_alert public.recharge_limit_alerts;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can allow more recharges';
  end if;
  select * into v_me from public.staff where id = auth.uid();
  select * into v_alert from public.recharge_limit_alerts where id = p_alert_id for update;
  if v_alert.id is null or v_alert.kind <> 'stopped' then
    raise exception 'This alert can''t be unlocked';
  end if;
  if v_alert.unlocked_at is not null then
    raise exception 'Already allowed by % at %', v_alert.unlocked_by_name,
      to_char(v_alert.unlocked_at at time zone 'Asia/Kolkata', 'HH12:MI AM');
  end if;
  if v_alert.day <> public.india_today() then
    raise exception 'This was on an earlier day. A new day has started, so the campus can already recharge again.';
  end if;
  update public.recharge_limit_alerts
     set unlocked_at = now(), unlocked_by = v_me.id, unlocked_by_name = v_me.full_name,
         dismissed_at = now(), dismissed_by = v_me.id, dismissed_by_name = v_me.full_name
   where id = p_alert_id
  returning * into v_alert;
  return v_alert;
end;
$$;

-- Hide an alert from Super Home. For a 'stopped' alert this means "keep it paused".
create function public.super_dismiss_recharge_alert(p_alert_id bigint)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_me public.staff;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can do this';
  end if;
  select * into v_me from public.staff where id = auth.uid();
  update public.recharge_limit_alerts
     set dismissed_at = now(), dismissed_by = v_me.id, dismissed_by_name = v_me.full_name
   where id = p_alert_id and dismissed_at is null;
end;
$$;

-- Alerts that still need a look: not dismissed, and 'stopped' ones only from today
-- (a new day lifts the pause by itself). Newest first.
create function public.super_open_recharge_alerts()
returns setof public.recharge_limit_alerts
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can see recharge alerts';
  end if;
  return query
    select * from public.recharge_limit_alerts a
     where a.dismissed_at is null
       and (a.kind = 'notify' and a.day >= public.india_today() - 6
            or a.kind = 'stopped' and a.day = public.india_today())
     order by a.updated_at desc;
end;
$$;

-- One campus today: total, the limits, and whether it is paused / allowed more.
create function public.super_campus_recharge_today(p_zone_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_lim   public.recharge_limits;
  v_alert public.recharge_limit_alerts;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can see this';
  end if;
  select * into v_lim from public.recharge_limits;
  select * into v_alert from public.recharge_limit_alerts
   where zone_id = p_zone_id and day = public.india_today() and kind = 'stopped';
  return jsonb_build_object(
    'total', public.campus_recharged_today(p_zone_id),
    'notify_at', v_lim.notify_at,
    'stop_at', v_lim.stop_at,
    'stopped_alert', case when v_alert.id is null then null else to_jsonb(v_alert) end);
end;
$$;

revoke execute on function public.super_set_recharge_limits(integer, integer) from public, anon;
revoke execute on function public.super_unlock_campus_recharges(bigint) from public, anon;
revoke execute on function public.super_dismiss_recharge_alert(bigint) from public, anon;
revoke execute on function public.super_open_recharge_alerts() from public, anon;
revoke execute on function public.super_campus_recharge_today(uuid) from public, anon;
grant execute on function public.super_set_recharge_limits(integer, integer) to authenticated;
grant execute on function public.super_unlock_campus_recharges(bigint) to authenticated;
grant execute on function public.super_dismiss_recharge_alert(bigint) to authenticated;
grant execute on function public.super_open_recharge_alerts() to authenticated;
grant execute on function public.super_campus_recharge_today(uuid) to authenticated;
