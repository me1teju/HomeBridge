-- =====================================================================
-- Phase 6 step 1: parent accounts (owner's decisions, 2026-11-15)
--  • No SMS. A parent signs up with phone number + email + password and
--    confirms the EMAIL with a code. The phone number is not verified
--    (accepted by the owner). Login = phone number + password.
--  • A parent sees the students whose contacts have their phone number
--    (set by operators), with balances, and can send "Call me".
--  • One device at a time: parents.active_device_id is the phone that
--    logged in last; the app on any other phone logs itself out.
--  • Notifications for parents: missed call, and low balance (one alert
--    each time the balance drops below 20).
-- =====================================================================


-- Create my parent record after confirming my email (called once by the app).
create function public.register_parent(p_phone text, p_full_name text)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_user  auth.users;
  v_phone text := public.normalize_phone(p_phone);
begin
  select * into v_user from auth.users where id = auth.uid();
  if not found or v_user.is_anonymous then
    raise exception 'Please sign up first';
  end if;
  if v_user.email_confirmed_at is null then
    raise exception 'Please confirm your email first';
  end if;
  if public.is_staff() then
    raise exception 'Staff accounts can''t be used in the parent app';
  end if;
  if exists (select 1 from public.parents where id = v_user.id) then
    return json_build_object('ok', true);  -- already done
  end if;
  if v_phone !~ '^\+91[0-9]{10}$' then
    raise exception 'Please enter a 10-digit mobile number';
  end if;
  if coalesce(trim(p_full_name), '') = '' then
    raise exception 'Please enter your name';
  end if;
  if exists (select 1 from public.parents where phone = v_phone) then
    raise exception 'This phone number already has an account. Use "Forgot password" to get in.';
  end if;

  insert into public.parents (id, phone, email, full_name)
  values (v_user.id, v_phone, v_user.email, trim(p_full_name));
  return json_build_object('ok', true);
end;
$$;


-- For the parent-login Edge Function only: which email belongs to this phone?
-- (Never given to apps, so nobody can look up a parent's email.)
create function public.parent_login_email(p_phone text)
returns text
language sql stable security definer set search_path = '' as $$
  select u.email from public.parents p join auth.users u on u.id = p.id
   where p.phone = public.normalize_phone(p_phone);
$$;


-- This phone is now my only device (called right after login).
create function public.parent_claim_device(p_device_id text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(trim(p_device_id), '') = '' then
    raise exception 'Missing device';
  end if;
  update public.parents set active_device_id = p_device_id where id = auth.uid();
  if not found then
    raise exception 'Parent account not found';
  end if;
end;
$$;


-- Everything the parent app's main screen needs.
create function public.parent_home()
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_parent public.parents;
begin
  select * into v_parent from public.parents where id = auth.uid();
  if not found then
    raise exception 'Parent account not found';
  end if;

  return json_build_object(
    'parent', json_build_object('name', v_parent.full_name, 'phone', v_parent.phone,
                                'active_device_id', v_parent.active_device_id),
    'students', coalesce((
      select json_agg(json_build_object(
               'student_id', s.id, 'code', s.student_code, 'name', s.full_name,
               'balance', s.balance, 'is_blocked', s.is_blocked,
               'slot', c.slot, 'my_name', c.contact_name)
             order by s.full_name)
        from public.student_contacts c
        join public.students s on s.id = c.student_id and s.deleted_at is null
       where c.phone = v_parent.phone), '[]'::json),
    'unread', (select count(*) from public.notifications n
                where n.recipient = 'parent' and n.parent_id = v_parent.id
                  and n.read_at is null and n.expires_at > now())
  );
end;
$$;


-- "Call me": a notification shown on the kiosk after the student logs in.
-- At most one every 2 minutes per student, so a stuck button can't flood it.
create function public.parent_call_me(p_student_id uuid)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_parent public.parents;
  v_slot   smallint;
begin
  select * into v_parent from public.parents where id = auth.uid();
  if not found then
    raise exception 'Parent account not found';
  end if;

  select c.slot into v_slot from public.student_contacts c
    join public.students s on s.id = c.student_id and s.deleted_at is null
   where c.student_id = p_student_id and c.phone = v_parent.phone;
  if not found then
    raise exception 'You are not linked to this student';
  end if;

  if exists (select 1 from public.notifications
              where recipient = 'student' and kind = 'call_me' and student_id = p_student_id
                and contact_slot = v_slot and created_at > now() - interval '2 minutes') then
    return json_build_object('ok', false, 'error', 'Already sent. You can send another in 2 minutes.');
  end if;

  insert into public.notifications (recipient, kind, student_id, parent_id, contact_slot)
  values ('student', 'call_me', p_student_id, v_parent.id, v_slot);
  return json_build_object('ok', true);
end;
$$;


-- Mark my notifications as read (when the parent opens the list).
create function public.parent_mark_read()
returns void
language sql security definer set search_path = '' as $$
  update public.notifications set read_at = now()
   where recipient = 'parent' and parent_id = auth.uid() and read_at is null;
$$;


-- ---------------------------------------------------------------------
-- Automatic parent notifications
-- ---------------------------------------------------------------------

-- Missed call: a notification for each invited parent who has an account.
create function public.notify_missed_call() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'missed' and old.status is distinct from 'missed' then
    insert into public.notifications (recipient, kind, student_id, parent_id, contact_slot)
    select 'parent', 'missed_call', new.student_id, p.id, cp.contact_slot
      from public.call_participants cp
      join public.parents p on p.phone = cp.phone
     where cp.call_id = new.id;
  end if;
  return new;
end;
$$;
create trigger calls_missed_notify after update of status on public.calls
  for each row execute function public.notify_missed_call();

-- Low balance: ONE alert each time the balance drops below 20; re-armed when it's 20 or more again.
create function public.notify_low_balance() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.balance >= 20 then
    new.low_balance_alert_sent := false;
  elsif new.balance < old.balance and not old.low_balance_alert_sent then
    new.low_balance_alert_sent := true;
    insert into public.notifications (recipient, kind, student_id, parent_id, contact_slot)
    select 'parent', 'low_balance', new.id, p.id, c.slot
      from public.student_contacts c
      join public.parents p on p.phone = c.phone
     where c.student_id = new.id;
  end if;
  return new;
end;
$$;
create trigger students_low_balance before update of balance on public.students
  for each row execute function public.notify_low_balance();


-- Who may call what
revoke execute on function public.register_parent(text, text) from public, anon;
revoke execute on function public.parent_login_email(text) from public, anon, authenticated;
revoke execute on function public.parent_claim_device(text) from public, anon;
revoke execute on function public.parent_home() from public, anon;
revoke execute on function public.parent_call_me(uuid) from public, anon;
revoke execute on function public.parent_mark_read() from public, anon;
revoke execute on function public.notify_missed_call() from public, anon, authenticated;
revoke execute on function public.notify_low_balance() from public, anon, authenticated;
grant execute on function public.register_parent(text, text) to authenticated;
grant execute on function public.parent_login_email(text) to service_role;
grant execute on function public.parent_claim_device(text) to authenticated;
grant execute on function public.parent_home() to authenticated;
grant execute on function public.parent_call_me(uuid) to authenticated;
grant execute on function public.parent_mark_read() to authenticated;
