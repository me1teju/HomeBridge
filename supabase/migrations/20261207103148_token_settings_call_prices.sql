-- Call prices set by super users (owner, 2026-12-07; step 1 of "token settings").
--
-- Until now the prices lived in code (call_rate(): video 2.5, audio 2). Now they live in one
-- settings row that super users change in the Super app (Token rules screen, step 3):
--   video_rate, audio_rate : tokens a minute, 0 to 100, at most one decimal (balances are x.x).
--                            0 = that kind of call is free.
--   calls_free             : the "Free calls" switch: every call costs nothing, whatever the
--                            prices say (they are kept for when it is switched off again).
--                            Students keep their balance; a 0 balance can still call.
-- The price is LOCKED WHEN THE CALL STARTS (owner): it is saved on the call (calls.rate) and
-- every minute of that call, also for family members added later, costs that price. A price
-- change only affects calls started after it. Calls that started before this migration have no
-- saved price and keep using the current price, as before.
-- Free minutes: call_charges only holds real charges (tokens > 0), so a free minute adds no row
-- and changes no balance; the minute is still counted (meter_minutes, calls.minutes_charged).
-- The kiosk gets the prices with the student's data (kiosk_student_view, refreshed every 15 s)
-- instead of having them typed into its code.
-- The same row also holds the parent contact fee (contact_fee_on / contact_fee); step 2 uses it.
-- Starting values = today's prices, fee off: nothing changes for anyone until a super user does.

-- ---------------------------------------------------------------------
-- 1. Settings (one row) and a log of every change
-- ---------------------------------------------------------------------
create table public.token_settings (
  id              boolean primary key default true check (id),   -- only one row
  video_rate      numeric(10,1) not null default 2.5 check (video_rate between 0 and 100),
  audio_rate      numeric(10,1) not null default 2.0 check (audio_rate between 0 and 100),
  calls_free      boolean not null default false,
  contact_fee_on  boolean not null default false,
  contact_fee     integer not null default 50 check (contact_fee between 1 and 1000),
  updated_at      timestamptz not null default now(),
  updated_by      uuid,
  updated_by_name text
);
insert into public.token_settings default values;

create table public.token_setting_changes (
  id          bigint generated always as identity primary key,
  setting     text not null,     -- 'video_rate', 'audio_rate', 'calls_free', 'contact_fee_on', 'contact_fee'
  old_value   text not null,
  new_value   text not null,
  staff_id    uuid,
  staff_name  text not null,
  created_at  timestamptz not null default now()
);
create index token_setting_changes_created on public.token_setting_changes (created_at desc);

alter table public.token_settings        enable row level security;
alter table public.token_setting_changes enable row level security;
revoke all on public.token_settings, public.token_setting_changes from anon, authenticated;
grant select on public.token_settings, public.token_setting_changes to authenticated;
create policy "token settings read" on public.token_settings for select to authenticated
  using (public.is_super_user());
create policy "token setting changes read" on public.token_setting_changes for select to authenticated
  using (public.is_super_user());
-- The change log never changes (same guard as the other logs).
create trigger token_setting_changes_frozen
  before update or delete on public.token_setting_changes
  for each row execute function public.balance_changes_frozen();

-- ---------------------------------------------------------------------
-- 2. The price of a call type RIGHT NOW (for new calls). Was a fixed "immutable" function;
--    now it reads the settings, so it must be "stable" (else the database may reuse an old answer).
-- ---------------------------------------------------------------------
create or replace function public.call_rate(p_call_type text)
returns numeric
language sql
stable
security definer
set search_path = ''
as $function$
  select (case when s.calls_free then 0
               when p_call_type = 'video' then s.video_rate
               when p_call_type = 'audio' then s.audio_rate end)::numeric(10,1)
    from public.token_settings s where s.id;
$function$;

-- The price locked on a call (calls that started before this migration: today's price).
alter table public.calls add column rate numeric(10,1) check (rate >= 0);

create function public.call_locked_rate(p_call public.calls)
returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(p_call.rate, public.call_rate(p_call.call_type))::numeric(10,1);
$$;
revoke execute on function public.call_locked_rate(public.calls) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Per-minute charging: the call's locked price; free minutes are counted, not charged.
--    (Otherwise the same as 20261119160400_leave_grace_and_login_in_call.)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.charge_due_minutes(p_call_id uuid, p_until timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_call    public.calls;
  v_part    public.call_participants;
  v_rate    numeric(10,1);
  v_balance numeric(10,1);
begin
  select * into v_call from public.calls where id = p_call_id for update;
  if v_call.connected_at is null then
    return true;  -- nobody joined: nothing to charge
  end if;
  v_rate := public.call_locked_rate(v_call);

  loop
    -- The meter whose next minute starts first. Minute 1 is due on joining;
    -- minute n+1 is due once MORE than n×60 s have passed (1:00 exactly = 1 minute).
    select cp.* into v_part from public.call_participants cp
     where cp.call_id = p_call_id
       and cp.meter_started_at is not null and cp.left_at is null
       and (cp.meter_minutes = 0
            or cp.meter_started_at + make_interval(secs => cp.meter_minutes * 60)
               < least(p_until, coalesce(cp.left_pending_at, p_until)))
     order by cp.meter_started_at + make_interval(secs => cp.meter_minutes * 60), cp.contact_slot
     limit 1
       for update of cp;
    exit when not found;

    if v_rate > 0 then
      select balance into v_balance from public.students where id = v_call.student_id for update;
      if v_balance < v_rate then
        return false;
      end if;

      update public.students set balance = balance - v_rate
       where id = v_call.student_id
      returning balance into v_balance;

      insert into public.call_charges
        (call_id, participant_id, stint_started_at, minute_number, tokens, balance_after)
      values (v_call.id, v_part.id, v_part.meter_started_at, v_part.meter_minutes + 1, v_rate, v_balance);
    end if;
    -- Free minute (price 0): counted, nothing taken off, no charge row.

    update public.call_participants set meter_minutes = meter_minutes + 1 where id = v_part.id;

    update public.calls
       set minutes_charged = minutes_charged + 1,
           tokens_charged  = tokens_charged + v_rate
     where id = v_call.id;
  end loop;
  return true;
end;
$function$;

-- What all meters together cost a minute right now (kiosk's live line): the locked price.
CREATE OR REPLACE FUNCTION public.call_current_rate(p_call_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select (public.call_locked_rate(c) * greatest(1, (
            select count(*) from public.call_participants cp
             where cp.call_id = c.id and cp.joined_at is not null and cp.left_at is null)))::numeric(10,1)
    from public.calls c
   where c.id = p_call_id;
$function$;

-- ---------------------------------------------------------------------
-- 4. Starting a call: check and LOCK today's price on the call.
--    (Otherwise the same as 20261206151439_unanswered_ring_limit.)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_start_call(p_session_id uuid, p_slot integer, p_call_type text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_session public.kiosk_sessions;
  v_student public.students;
  v_contact public.student_contacts;
  v_call_id uuid := gen_random_uuid();
  v_old     uuid;
  v_rate    numeric(10,1);
begin
  if p_call_type not in ('audio', 'video') then
    raise exception 'Unknown call type';
  end if;

  select ks.* into v_session from public.kiosk_sessions ks
    join public.kiosks k on k.id = ks.kiosk_id
   where ks.id = p_session_id and k.auth_user_id = auth.uid() and k.is_enabled and ks.ended_at is null;
  if not found then
    raise exception 'Session ended. Please log in again.';
  end if;

  select * into v_student from public.students where id = v_session.student_id for update;
  if v_student.is_blocked or v_student.deleted_at is not null then
    raise exception 'This ID is blocked. Please see the operator.';
  end if;

  select * into v_contact from public.student_contacts
   where student_id = v_student.id and slot = p_slot;
  if not found then
    raise exception 'This contact is not set up. Ask the operator to add it.';
  end if;

  -- The price for this whole call, fixed now. Free (0): any balance, also 0, may call.
  v_rate := public.call_rate(p_call_type);
  if v_student.balance < v_rate then
    raise exception 'Not enough tokens for a % call. Please recharge with the operator.', p_call_type;
  end if;

  -- Don't ring a parent who is already in (or being rung for) another call.
  if public.parent_busy_elsewhere(v_contact.phone, null, v_student.id, v_session.kiosk_id) then
    raise exception '% is on another call right now. Please try again in a few minutes.', v_contact.contact_name;
  end if;

  -- At most 5 unanswered rings to this contact in 10 minutes.
  perform public.ring_limit_check(v_student.id, v_contact.phone, v_contact.contact_name);

  -- Any call still open on this kiosk or for this student (e.g. after a crash) is ended first.
  for v_old in select id from public.calls
                where status in ('ringing', 'connected')
                  and (kiosk_id = v_session.kiosk_id or student_id = v_student.id) loop
    perform public.end_call(v_old, 'replaced');
  end loop;

  insert into public.calls (id, student_id, kiosk_id, session_id, call_type, livekit_room, rate)
  values (v_call_id, v_student.id, v_session.kiosk_id, v_session.id, p_call_type, 'hb-' || v_call_id, v_rate);

  insert into public.call_participants (call_id, contact_slot, phone, parent_id)
  values (v_call_id, p_slot, v_contact.phone,
          (select id from public.parents where phone = v_contact.phone));

  return json_build_object('call_id', v_call_id, 'room', 'hb-' || v_call_id,
                           'call_type', p_call_type, 'contact_name', v_contact.contact_name,
                           'slot', p_slot, 'rate', v_rate);
end;
$function$;

-- ---------------------------------------------------------------------
-- 5. Kiosk's live call screen: the call's locked price.
--    (Otherwise the same as 20261124084838_parent_on_other_call.)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_call_status(p_call_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_call     public.calls;
  v_balance  numeric(10,1);
  v_ended_by text;
  v_rate     numeric(10,1);
  v_base     numeric(10,1);
  v_next     timestamptz;
begin
  select c.* into v_call from public.calls c
    join public.kiosks k on k.id = c.kiosk_id
   where c.id = p_call_id and k.auth_user_id = auth.uid();
  if not found then
    raise exception 'Call not found';
  end if;
  select balance into v_balance from public.students where id = v_call.student_id;
  v_rate := public.call_current_rate(v_call.id);
  v_base := public.call_locked_rate(v_call);

  select min(cp.meter_started_at + make_interval(secs => cp.meter_minutes * 60)) into v_next
    from public.call_participants cp
   where cp.call_id = v_call.id and cp.meter_started_at is not null and cp.left_at is null;

  if v_call.end_reason in ('parent_left', 'declined') then
    select coalesce(sc.contact_name, 'Contact ' || cp.contact_slot) into v_ended_by
      from public.call_participants cp
      left join public.student_contacts sc
        on sc.student_id = v_call.student_id and sc.slot = cp.contact_slot
     where cp.call_id = v_call.id
       and (case when v_call.end_reason = 'declined' then cp.outcome = 'declined'
                 else cp.left_at is not null end)
     order by cp.left_at desc nulls last, cp.invited_at desc
     limit 1;
  end if;

  return json_build_object(
    'status', v_call.status,
    'end_reason', v_call.end_reason,
    'ended_by', v_ended_by,
    'server_now', now(),
    'connected_at', v_call.connected_at,
    'ended_at', v_call.ended_at,
    'minutes_charged', v_call.minutes_charged,
    'tokens_charged', v_call.tokens_charged,
    'rate', v_rate,
    'base_rate', v_base,
    'balance', v_balance,
    -- Paid up to this moment (the next meter minute). If the balance can't
    -- pay it, the kiosk hangs up here (and the server ends it anyway).
    'paid_until', coalesce(v_next, v_call.connected_at),
    'can_pay_next_minute', v_balance >= v_base,
    -- Everyone invited: 'ringing', 'in_call', 'left', 'missed' or 'declined'.
    'participants', coalesce((
      select json_agg(json_build_object(
               'slot', cp.contact_slot,
               'name', coalesce(sc.contact_name, 'Contact ' || cp.contact_slot),
               'state', case
                          when cp.outcome = 'ringing' then 'ringing'
                          when cp.joined_at is not null and cp.left_at is null then 'in_call'
                          -- re-invited after leaving, and that ring was missed or declined
                          when cp.outcome in ('missed', 'declined') and (cp.left_at is null or cp.invited_at > cp.left_at)
                            then cp.outcome
                          when cp.joined_at is not null then 'left'
                          else cp.outcome
                        end,
               -- Ringing, and their phone said it's on another call (this ring).
               'on_other_call', cp.outcome = 'ringing' and cp.busy_elsewhere_at is not null
                                and cp.busy_elsewhere_at >= cp.invited_at,
               'invited_at', cp.invited_at) order by cp.contact_slot)
        from public.call_participants cp
        left join public.student_contacts sc
          on sc.student_id = v_call.student_id and sc.slot = cp.contact_slot
       where cp.call_id = v_call.id), '[]'::json)
  );
end;
$function$;

-- ---------------------------------------------------------------------
-- 6. Kiosk home: the student's data now also carries today's prices.
--    (Otherwise the same as before.)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_student_view(p_student_id uuid)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select json_build_object(
    'student', json_build_object('code', s.student_code, 'name', s.full_name, 'balance', s.balance),
    'prices', json_build_object('video', public.call_rate('video'), 'audio', public.call_rate('audio'),
                                'free', (select t.calls_free from public.token_settings t where t.id)),
    'contacts', coalesce((
      select json_agg(json_build_object('slot', c.slot, 'name', c.contact_name, 'phone', c.phone) order by c.slot)
        from public.student_contacts c where c.student_id = s.id), '[]'::json),
    'notifications', coalesce((
      select json_agg(json_build_object('id', n.id, 'kind', n.kind, 'slot', n.contact_slot,
                                        'contact_name', c.contact_name, 'created_at', n.created_at,
                                        'read', n.read_at is not null)
                      order by n.created_at desc)
        from public.notifications n
        left join public.student_contacts c on c.student_id = n.student_id and c.slot = n.contact_slot
       where n.student_id = s.id and n.recipient = 'student' and n.expires_at > now()), '[]'::json),
    'unread', (select count(*) from public.notifications n
                where n.student_id = s.id and n.recipient = 'student'
                  and n.expires_at > now() and n.read_at is null)
  )
  from public.students s where s.id = p_student_id;
$function$;

-- ---------------------------------------------------------------------
-- 7. Super users change the prices (Super app, step 3). Every changed value is logged.
-- ---------------------------------------------------------------------
create function public.super_set_call_prices(p_video numeric, p_audio numeric, p_free boolean)
returns public.token_settings
language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.staff;
  v_old public.token_settings;
  v_new public.token_settings;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can change call prices';
  end if;
  select * into v_me from public.staff where id = auth.uid();
  if p_video is null or p_audio is null or p_free is null then
    raise exception 'Enter both prices';
  end if;
  if p_video < 0 or p_audio < 0 or p_video > 100 or p_audio > 100 then
    raise exception 'A price must be between 0 and 100 tokens a minute';
  end if;
  if p_video <> round(p_video, 1) or p_audio <> round(p_audio, 1) then
    raise exception 'Prices can have at most one decimal (like 2.5)';
  end if;

  select * into v_old from public.token_settings where id for update;
  update public.token_settings
     set video_rate = p_video, audio_rate = p_audio, calls_free = p_free,
         updated_at = now(), updated_by = v_me.id, updated_by_name = v_me.full_name
   where id
  returning * into v_new;

  insert into public.token_setting_changes (setting, old_value, new_value, staff_id, staff_name)
  select x.setting, x.old_value, x.new_value, v_me.id, v_me.full_name
    from (values ('video_rate', trim_scale(v_old.video_rate)::text, trim_scale(v_new.video_rate)::text),
                 ('audio_rate', trim_scale(v_old.audio_rate)::text, trim_scale(v_new.audio_rate)::text),
                 ('calls_free', v_old.calls_free::text, v_new.calls_free::text)) as x(setting, old_value, new_value)
   where x.old_value <> x.new_value;
  return v_new;
end;
$$;
revoke execute on function public.super_set_call_prices(numeric, numeric, boolean) from public, anon;
grant execute on function public.super_set_call_prices(numeric, numeric, boolean) to authenticated;
