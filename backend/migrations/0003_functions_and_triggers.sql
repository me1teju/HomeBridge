-- Triggers and the few functions they need. Unless a comment here says it was
-- changed, a function is copied unchanged from the Supabase database.

-- Changed: auth.uid() is now the id the server puts on its transaction.
create function public.actor_id() returns uuid
language sql stable set search_path = ''
as $$ select nullif(current_setting('app.actor_id', true), '')::uuid $$;

-- Changed: queue the push for the Rust worker instead of calling an Edge Function.
create function public.request_push(p_body jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.push_outbox (kind, ref_id) values (p_body ->> 'kind', p_body ->> 'id');
  perform pg_notify('push_outbox', '');
end;
$$;

-- Changed: PG_CONTEXT can't see Rust code, so the server names the reason in
-- app.balance_reason (hb_db::balance). Anything else is still "unexplained".
create function public.log_balance_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_reason text := coalesce(current_setting('app.balance_reason', true), '');
  v_approved boolean;
begin
  if new.balance is not distinct from old.balance then
    return null;
  end if;
  v_approved := v_reason in ('recharge', 'recharge_undo', 'contact_fee',
                             'contact_fee_undo', 'call_minute', 'student_deleted');
  insert into public.balance_changes
    (student_id, student_code, old_balance, new_balance, delta, reason, via, auth_uid)
  values (
    new.id, new.student_code, old.balance, new.balance, new.balance - old.balance,
    case when v_approved then v_reason else 'unexplained' end,
    case when v_approved then v_reason
         else left(format('db user %s, app %s', current_user,
                          coalesce(nullif(current_setting('application_name', true), ''), '?')), 200)
    end,
    public.actor_id()
  );
  return null;
exception when others then
  -- Never let logging break a recharge or call billing; the nightly balance check
  -- (which doesn't depend on this log) would still find any difference.
  raise warning 'balance log failed for student %: %', new.id, sqlerrm;
  return null;
end;
$$;

-- Changed: auth.uid() -> public.actor_id().
CREATE OR REPLACE FUNCTION public.card_event_add(p_card_uid text, p_event text, p_student_id uuid, p_other_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_staff public.staff;
  v_s     public.students;
  v_o     public.students;
begin
  select * into v_staff from public.staff where id = public.actor_id();
  if p_student_id is not null then select * into v_s from public.students where id = p_student_id; end if;
  if p_other_id is not null then select * into v_o from public.students where id = p_other_id; end if;
  insert into public.card_events (card_uid, event, student_id, student_code, student_name, zone_id,
                                  other_student_id, other_student_code, other_zone_id, reason,
                                  staff_id, staff_name)
  values (p_card_uid, p_event, v_s.id, v_s.student_code, v_s.full_name, v_s.zone_id,
          v_o.id, v_o.student_code, v_o.zone_id, p_reason,
          v_staff.id, coalesce(v_staff.full_name, 'System'));
end;
$function$
;

-- Changed: notify the server's WebSocket hub instead of Supabase Realtime.
create function public.ping_kiosk_on_student_notice() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_session uuid;
begin
  if new.recipient <> 'student' then
    return new;
  end if;
  for v_session in
    select s.id from public.kiosk_sessions s
     where s.student_id = new.student_id and s.ended_at is null
  loop
    perform pg_notify('kiosk_events', json_build_object('type', 'notice', 'session_id', v_session)::text);
  end loop;
  return new;
end;
$$;

-- Unchanged from here to the triggers.
CREATE OR REPLACE FUNCTION public.is_campus_code(p text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select coalesce(p, '') ~ '^[A-Z]{3}(0[1-9]|[1-9][0-9])$';
$function$
;

CREATE OR REPLACE FUNCTION public.staff_campus_code_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_owner uuid;
begin
  if tg_op = 'UPDATE' and public.is_campus_code(old.login_id)
     and new.login_id is not null and new.login_id is distinct from old.login_id then
    raise exception 'Campus ID % can''t be changed: roll numbers start with it.', old.login_id;
  end if;
  if public.is_campus_code(new.login_id)
     and (tg_op = 'INSERT' or new.login_id is distinct from old.login_id) then
    select staff_id into v_owner from public.campus_codes where code = new.login_id;
    if v_owner is not null and v_owner <> new.id then
      raise exception 'Campus ID % was already used by another campus. Choose another one.', new.login_id;
    end if;
    if v_owner is null then
      insert into public.campus_codes (code, staff_id) values (new.login_id, new.id);
    end if;
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.students_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  new.student_code := upper(trim(new.student_code));
  new.full_name    := trim(new.full_name);

  if new.student_code !~ '^[A-Z0-9-]{3,20}$' then
    raise exception 'Student ID "%" must be 3–20 letters, numbers or dashes', new.student_code;
  end if;
  if new.full_name = '' then
    raise exception 'Student name is required';
  end if;

  -- New students always start at 0. Tokens only come from a logged recharge.
  if tg_op = 'INSERT' then
    new.balance := 0;
  end if;

  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.student_cards_follow_student()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    update public.student_cards
       set student_id = null, updated_at = now()
     where student_id = new.id and status = 'active';
  end if;
  if new.zone_id is distinct from old.zone_id then
    update public.student_cards
       set zone_id = new.zone_id, updated_at = now()
     where student_id = new.id;
  end if;
  return null;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.log_card_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if tg_op = 'INSERT' then
    if new.student_id is not null then
      perform public.card_event_add(new.card_uid, 'given', new.student_id, null, null);
    end if;
    return null;
  end if;
  if new.status = 'blocked' and old.status = 'active' then
    perform public.card_event_add(new.card_uid, 'blocked', old.student_id, null, new.blocked_reason);
  end if;
  if new.status = 'active' and old.status = 'blocked' then
    perform public.card_event_add(new.card_uid, 'unblocked', new.student_id, null, null);
  end if;
  if new.student_id is distinct from old.student_id then
    if old.student_id is null then
      perform public.card_event_add(new.card_uid, 'given', new.student_id, null, null);
    elsif new.student_id is null then
      perform public.card_event_add(new.card_uid, 'freed', old.student_id, null, null);
    else
      perform public.card_event_add(new.card_uid, 'moved', new.student_id, old.student_id, null);
    end if;
  end if;
  return null;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.log_call_ring()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if tg_op = 'INSERT'
     or (new.outcome = 'ringing' and (old.outcome is distinct from 'ringing'
                                      or new.invited_at is distinct from old.invited_at)) then
    insert into public.call_rings (participant_id, student_id, phone, rung_at)
    select new.id, c.student_id, new.phone, new.invited_at
      from public.calls c where c.id = new.call_id;
  end if;
  if tg_op = 'UPDATE' and new.meter_started_at is not null
     and new.meter_started_at is distinct from old.meter_started_at then
    update public.call_rings set answered_at = new.meter_started_at
     where participant_id = new.id and answered_at is null;
  end if;
  return null;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.notify_missed_call()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  -- The call stopped ringing without being answered (ringing -> missed/ended).
  -- end_call() changes the call first and the participants after, so here the
  -- people who were never reached still have outcome 'ringing'.
  if old.status = 'ringing' and new.status in ('missed', 'ended') then
    insert into public.notifications (recipient, kind, student_id, parent_id, contact_slot)
    select 'parent', 'missed_call', new.student_id, p.id, cp.contact_slot
      from public.call_participants cp
      join public.parents p on p.phone = cp.phone
     where cp.call_id = new.id
       and cp.outcome in ('ringing', 'missed')
       and not cp.is_added;
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.push_on_participant()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform public.request_push(jsonb_build_object('kind', 'incoming_call', 'id', new.id));
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.push_on_call_end()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if old.status = 'ringing' and new.status <> 'ringing' then
    perform public.request_push(jsonb_build_object('kind', 'call_update', 'id', new.id));
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.push_on_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.recipient = 'parent' then
    perform public.request_push(jsonb_build_object('kind', 'notice', 'id', new.id));
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.push_on_limit_alert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform public.request_push(jsonb_build_object('kind', 'limit_alert', 'id', new.id));
  return null;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.on_added_participant_done()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.is_added and old.outcome = 'ringing' and new.outcome <> 'ringing' then
    perform public.request_push(jsonb_build_object('kind', 'participant_update', 'id', new.id));
    if new.outcome = 'missed' then
      insert into public.notifications (recipient, kind, student_id, parent_id, contact_slot)
      select 'parent', 'missed_call', c.student_id, p.id, new.contact_slot
        from public.calls c
        join public.parents p on p.phone = new.phone
       where c.id = new.call_id
         and c.status <> 'missed';  -- a call nobody answered already alerts everyone (notify_missed_call)
    end if;
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.balance_changes_frozen()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  raise exception 'Balance log rows can''t be changed or deleted.';
end;
$function$
;

CREATE OR REPLACE FUNCTION public.student_import_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  new.created_at    := now();
  new.import_status := 'error';
  new.import_error  := 'Student import is switched off: students are added with their card in the Campus app.';
  return new;
end;
$function$
;

-- Triggers
CREATE TRIGGER balance_changes_frozen BEFORE DELETE OR UPDATE ON public.balance_changes FOR EACH ROW EXECUTE FUNCTION balance_changes_frozen();
CREATE TRIGGER balance_changes_no_truncate BEFORE TRUNCATE ON public.balance_changes FOR EACH STATEMENT EXECUTE FUNCTION balance_changes_frozen();
CREATE TRIGGER call_participants_added_done AFTER UPDATE OF outcome ON public.call_participants FOR EACH ROW EXECUTE FUNCTION on_added_participant_done();
CREATE TRIGGER call_participants_push AFTER INSERT ON public.call_participants FOR EACH ROW EXECUTE FUNCTION push_on_participant();
CREATE TRIGGER call_participants_ring_log AFTER INSERT OR UPDATE OF outcome, invited_at, meter_started_at ON public.call_participants FOR EACH ROW EXECUTE FUNCTION log_call_ring();
CREATE TRIGGER calls_missed_notify AFTER UPDATE OF status ON public.calls FOR EACH ROW EXECUTE FUNCTION notify_missed_call();
CREATE TRIGGER calls_push_on_end AFTER UPDATE OF status ON public.calls FOR EACH ROW EXECUTE FUNCTION push_on_call_end();
CREATE TRIGGER campus_codes_frozen BEFORE DELETE OR UPDATE ON public.campus_codes FOR EACH ROW EXECUTE FUNCTION balance_changes_frozen();
CREATE TRIGGER card_events_frozen BEFORE DELETE OR UPDATE ON public.card_events FOR EACH ROW EXECUTE FUNCTION balance_changes_frozen();
CREATE TRIGGER card_token_resets_frozen BEFORE DELETE OR UPDATE ON public.card_token_resets FOR EACH ROW EXECUTE FUNCTION balance_changes_frozen();
CREATE TRIGGER contact_changes_frozen BEFORE DELETE OR UPDATE ON public.contact_changes FOR EACH ROW EXECUTE FUNCTION balance_changes_frozen();
CREATE TRIGGER notifications_ping_kiosk AFTER INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION ping_kiosk_on_student_notice();
CREATE TRIGGER notifications_push AFTER INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION push_on_notice();
CREATE TRIGGER recharge_limit_alerts_push AFTER INSERT ON public.recharge_limit_alerts FOR EACH ROW EXECUTE FUNCTION push_on_limit_alert();
CREATE TRIGGER staff_campus_code_guard AFTER INSERT OR UPDATE OF login_id ON public.staff FOR EACH ROW EXECUTE FUNCTION staff_campus_code_guard();
CREATE TRIGGER student_cards_events AFTER INSERT OR UPDATE OF student_id, status ON public.student_cards FOR EACH ROW EXECUTE FUNCTION log_card_event();
CREATE TRIGGER student_import_row BEFORE INSERT ON public.student_import FOR EACH ROW EXECUTE FUNCTION student_import_row();
CREATE TRIGGER students_balance_log AFTER UPDATE OF balance ON public.students FOR EACH ROW EXECUTE FUNCTION log_balance_change();
CREATE TRIGGER students_cards_follow AFTER UPDATE OF deleted_at, zone_id ON public.students FOR EACH ROW EXECUTE FUNCTION student_cards_follow_student();
CREATE TRIGGER students_guard BEFORE INSERT OR UPDATE ON public.students FOR EACH ROW EXECUTE FUNCTION students_guard();
CREATE TRIGGER token_setting_changes_frozen BEFORE DELETE OR UPDATE ON public.token_setting_changes FOR EACH ROW EXECUTE FUNCTION balance_changes_frozen();

-- The settings rows the app needs from the first day.
insert into public.token_settings default values;
insert into public.recharge_limits (notify_at, stop_at) values (5000, 10000);

-- The role the server runs as: no TRUNCATE anywhere, and it can't rewrite logs.
do $$
begin
  create role hb_app nologin;
exception when duplicate_object or unique_violation then
  null;  -- roles are shared by every database on the server
end $$;
grant usage on schema public to hb_app;
grant select, insert, update, delete on all tables in schema public to hb_app;
grant usage, select on all sequences in schema public to hb_app;
alter default privileges in schema public grant select, insert, update, delete on tables to hb_app;
alter default privileges in schema public grant usage, select on sequences to hb_app;
revoke update, delete on public.balance_changes, public.campus_codes, public.card_events,
  public.card_token_resets, public.contact_changes, public.token_setting_changes from hb_app;
do $$
begin
  if to_regclass('public._sqlx_migrations') is not null then
    revoke insert, update, delete on public._sqlx_migrations from hb_app;
  end if;
end $$;
