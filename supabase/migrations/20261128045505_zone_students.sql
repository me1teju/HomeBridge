-- Zone students (owner, 2026-11-28)
-- Every student now belongs to ONE zone:
--   * a student can log in only at kiosks of their own zone
--   * a zone team sees, edits and recharges only its own students
--     (and sees only their contacts and calls)
--   * only super users can move a student to another zone (balance goes along)
-- Student IDs stay unique across ALL zones (owner's choice).
-- All existing students are put in ZONE-01 (owner's choice).

-- 1. The zone column ----------------------------------------------------------
alter table public.students
  add column zone_id uuid references public.staff (id);
create index students_zone on public.students (zone_id);

-- Existing students (also deleted ones, so their history stays with a zone) → ZONE-01.
update public.students
   set zone_id = (select id from public.staff where login_id = 'ZONE-01' and role = 'operator')
 where zone_id is null;


-- 2. Helpers -----------------------------------------------------------------
-- The caller's zone (their staff id), or null if the caller isn't an active zone.
create function public.my_zone_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.staff
   where id = auth.uid() and role = 'operator' and is_active and deleted_at is null;
$$;

-- May the caller look after this student? Super users: any student. Zones: their own.
create function public.can_manage_student(p_student_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_super_user()
      or exists (select 1 from public.students s
                  where s.id = p_student_id and s.zone_id = public.my_zone_id());
$$;

-- A zone a student can be put in: a zone that exists and isn't removed (blocked is OK).
create function public.check_student_zone(p_zone_id uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_zone_id is null then
    raise exception 'Please choose the student''s zone';
  end if;
  if not exists (select 1 from public.staff
                  where id = p_zone_id and role = 'operator' and deleted_at is null) then
    raise exception 'Zone not found';
  end if;
end;
$$;

revoke execute on function public.check_student_zone(uuid) from public, anon, authenticated;
revoke execute on function public.my_zone_id(), public.can_manage_student(uuid) from public, anon;
grant execute on function public.my_zone_id(), public.can_manage_student(uuid) to authenticated;


-- 3. Who can read what -------------------------------------------------------
drop policy "students read" on public.students;
create policy "students read" on public.students for select to authenticated
  using (
    public.is_super_user()
    or zone_id = public.my_zone_id()
    or exists (
      select 1 from public.student_contacts c
      where c.student_id = students.id and c.phone = public.my_parent_phone()
    )
  );

drop policy "contacts read" on public.student_contacts;
create policy "contacts read" on public.student_contacts for select to authenticated
  using (
    public.is_super_user()
    or phone = public.my_parent_phone()
    or exists (select 1 from public.students s
                where s.id = student_contacts.student_id and s.zone_id = public.my_zone_id())
  );

-- Calls: super users all; a zone sees the calls of its own students.
drop policy "calls read" on public.calls;
create policy "calls read" on public.calls for select to authenticated
  using (
    public.is_super_user()
    or exists (select 1 from public.students s
                where s.id = calls.student_id and s.zone_id = public.my_zone_id())
  );

drop policy "call participants read" on public.call_participants;
create policy "call participants read" on public.call_participants for select to authenticated
  using (
    public.is_super_user()
    or exists (select 1 from public.calls c join public.students s on s.id = c.student_id
                where c.id = call_participants.call_id and s.zone_id = public.my_zone_id())
  );

drop policy "call charges read" on public.call_charges;
create policy "call charges read" on public.call_charges for select to authenticated
  using (
    public.is_super_user()
    or exists (select 1 from public.calls c join public.students s on s.id = c.student_id
                where c.id = call_charges.call_id and s.zone_id = public.my_zone_id())
  );

drop policy "kiosk sessions read" on public.kiosk_sessions;
create policy "kiosk sessions read" on public.kiosk_sessions for select to authenticated
  using (
    public.is_super_user()
    or exists (select 1 from public.students s
                where s.id = kiosk_sessions.student_id and s.zone_id = public.my_zone_id())
  );

drop policy "notifications read" on public.notifications;
create policy "notifications read" on public.notifications for select to authenticated
  using (
    public.is_super_user()
    or exists (select 1 from public.students s
                where s.id = notifications.student_id and s.zone_id = public.my_zone_id())
    or (recipient = 'parent' and parent_id = auth.uid() and expires_at > now())
  );

-- Parents' details: the parent themselves and super users (the Admin app never reads them).
drop policy "parents read" on public.parents;
create policy "parents read" on public.parents for select to authenticated
  using (id = auth.uid() or public.is_super_user());


-- 4. Students: create (now with a zone) --------------------------------------
-- Zones: the student goes into the caller's own zone (p_zone_id is ignored).
-- Super users: must choose the zone.
drop function public.create_student(text, text);
create function public.create_student(p_student_code text, p_full_name text, p_zone_id uuid default null)
returns public.students
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := upper(trim(p_student_code));
  v_zone uuid;
  v_row  public.students;
begin
  if public.is_super_user() then
    v_zone := p_zone_id;
    perform public.check_student_zone(v_zone);
  else
    v_zone := public.my_zone_id();
    if v_zone is null then
      raise exception 'Only admins can add students';
    end if;
  end if;
  if v_code !~ '^[A-Z0-9-]{3,20}$' then
    raise exception 'Student ID must be 3–20 letters, numbers or dashes';
  end if;
  if coalesce(trim(p_full_name), '') = '' then
    raise exception 'Student name is required';
  end if;
  if exists (select 1 from public.students
             where upper(student_code) = v_code and deleted_at is null) then
    raise exception 'Student ID % is already used (it may be in another zone)', v_code;
  end if;

  insert into public.students (student_code, full_name, zone_id)
  values (v_code, trim(p_full_name), v_zone)
  returning * into v_row;
  return v_row;
end;
$$;
revoke execute on function public.create_student(text, text, uuid) from public, anon;
grant execute on function public.create_student(text, text, uuid) to authenticated;


-- 5. Students: edit, delete, block (own zone only) ---------------------------
create or replace function public.update_student(p_student_id uuid, p_student_code text, p_full_name text)
returns public.students
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := upper(trim(p_student_code));
  v_row  public.students;
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Student not found in your zone';
  end if;
  if v_code !~ '^[A-Z0-9-]{3,20}$' then
    raise exception 'Student ID must be 3–20 letters, numbers or dashes';
  end if;
  if coalesce(trim(p_full_name), '') = '' then
    raise exception 'Student name is required';
  end if;
  if exists (select 1 from public.students
             where upper(student_code) = v_code and deleted_at is null
               and id <> p_student_id) then
    raise exception 'Student ID % is already used (it may be in another zone)', v_code;
  end if;

  update public.students
     set student_code = v_code, full_name = trim(p_full_name)
   where id = p_student_id and deleted_at is null
  returning * into v_row;
  if not found then
    raise exception 'Student not found';
  end if;
  return v_row;
end;
$$;

create or replace function public.delete_student(p_student_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Student not found in your zone';
  end if;

  update public.students
     set deleted_at = now(), balance = 0
   where id = p_student_id and deleted_at is null;
  if not found then
    raise exception 'Student not found';
  end if;

  delete from public.student_contacts where student_id = p_student_id;
end;
$$;

create or replace function public.set_student_blocked(p_student_id uuid, p_blocked boolean, p_reason text default null)
returns public.students
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.students;
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Student not found in your zone';
  end if;

  update public.students
     set is_blocked = p_blocked,
         blocked_reason = case when p_blocked then nullif(trim(p_reason), '') else null end
   where id = p_student_id and deleted_at is null
  returning * into v_row;
  if not found then
    raise exception 'Student not found';
  end if;
  return v_row;
end;
$$;


-- 6. Contacts (own zone only) ------------------------------------------------
create or replace function public.remove_student_contact(p_student_id uuid, p_slot smallint)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Student not found in your zone';
  end if;
  delete from public.student_contacts where student_id = p_student_id and slot = p_slot;
end;
$$;

-- Same as 20261116063416, plus the zone check.
create or replace function public.set_student_contact(
  p_student_id uuid, p_slot smallint, p_contact_name text, p_phone text)
returns public.student_contacts
language plpgsql security definer set search_path = '' as $$
declare
  c_fee     constant integer := 50;  -- must match CONTACT_FEE in the admin app
  v_phone   text := public.normalize_phone(p_phone);
  v_staff   public.staff;
  v_student public.students;
  v_old     public.student_contacts;
  v_open    public.contact_fees;     -- this slot's paid fee that can still be undone
  v_row     public.student_contacts;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active;
  if not found then
    raise exception 'Only admins can change contacts';
  end if;
  if not public.can_manage_student(p_student_id) then
    raise exception 'Student not found in your zone';
  end if;
  if p_slot not between 1 and 5 then
    raise exception 'Contact slot must be between 1 and 5';
  end if;
  if v_phone !~ '^\+91[0-9]{10}$' then
    raise exception 'Phone number must be a 10-digit Indian mobile number';
  end if;
  if coalesce(trim(p_contact_name), '') = '' then
    raise exception 'Contact name is required';
  end if;
  select * into v_student from public.students
   where id = p_student_id and deleted_at is null
     for update;
  if not found then
    raise exception 'Student not found';
  end if;
  if exists (select 1 from public.student_contacts
             where student_id = p_student_id and phone = v_phone and slot <> p_slot) then
    raise exception 'This phone number is already a contact for this student';
  end if;

  select * into v_old from public.student_contacts where student_id = p_student_id and slot = p_slot;

  if found and v_old.phone = v_phone then
    null;  -- same number: only the name changes, free, nothing logged

  else
    -- Is the current contact one added by a fee that can still be undone?
    -- Then this is a typo fix: free, logged as a correction.
    if v_old.phone is not null then
      select f.* into v_open from public.contact_fees f
       where f.student_id = p_student_id and f.slot = p_slot
         and f.corrects_fee_id is null
         and f.created_at > now() - interval '5 minutes'
         and not exists (select 1 from public.contact_fee_reversals r where r.fee_id = f.id)
         and (f.phone = v_old.phone
              or exists (select 1 from public.contact_fees c
                          where c.corrects_fee_id = f.id and c.phone = v_old.phone))
       order by f.created_at desc
       limit 1;
    end if;

    if v_open.id is not null then
      insert into public.contact_fees (student_id, student_code, slot, contact_name, phone,
                                       staff_id, staff_name, amount, new_balance,
                                       corrects_fee_id, previous_contact_name, previous_phone)
      values (p_student_id, v_student.student_code, p_slot, trim(p_contact_name), v_phone,
              v_staff.id, v_staff.full_name, 0, v_student.balance,
              v_open.id, v_old.contact_name, v_old.phone);
    else
      -- A new contact: costs the fee.
      if v_student.balance < c_fee then
        raise exception 'Not enough tokens. Please recharge before adding a contact (adding a contact costs % tokens; the balance is %).',
          c_fee, trim_scale(v_student.balance);
      end if;
      update public.students set balance = balance - c_fee
       where id = p_student_id
      returning * into v_student;
      insert into public.contact_fees (student_id, student_code, slot, contact_name, phone,
                                       staff_id, staff_name, amount, new_balance,
                                       previous_contact_name, previous_phone)
      values (p_student_id, v_student.student_code, p_slot, trim(p_contact_name), v_phone,
              v_staff.id, v_staff.full_name, c_fee, v_student.balance,
              v_old.contact_name, v_old.phone);
    end if;
  end if;

  insert into public.student_contacts (student_id, slot, contact_name, phone)
  values (p_student_id, p_slot, trim(p_contact_name), v_phone)
  on conflict (student_id, slot)
    do update set contact_name = excluded.contact_name, phone = excluded.phone
  returning * into v_row;
  return v_row;
end;
$$;


-- 7. Recharge (own zone only; super users any student) -----------------------
create or replace function public.recharge_student(p_student_code text, p_amount integer)
returns public.recharges
language plpgsql security definer set search_path = '' as $$
declare
  v_staff   public.staff;
  v_student public.students;
  v_row     public.recharges;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active;
  if not found then
    raise exception 'Only admins and operators can recharge';
  end if;
  if p_amount is null or p_amount not in (50, 100, 200) then
    raise exception 'Recharge amount must be 50, 100 or 200';
  end if;

  select * into v_student from public.students
   where upper(student_code) = upper(trim(p_student_code)) and deleted_at is null
     and (v_staff.role = 'super_user' or zone_id = v_staff.id)
   for update;
  if not found then
    raise exception 'Student ID not found in your zone';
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
  return v_row;
end;
$$;


-- 8. Kiosk login: only at a kiosk of the student's own zone ------------------
-- Same as 20261119160400, plus the zone check.
create or replace function public.kiosk_student_login(p_student_code text)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_kiosk   public.kiosks;
  v_student public.students;
  v_session uuid;
begin
  select * into v_kiosk from public.kiosks where auth_user_id = auth.uid();
  if not found then
    raise exception 'This phone is not a registered kiosk';
  end if;
  if not v_kiosk.is_enabled then
    raise exception 'This kiosk is switched off. Please see the operator.';
  end if;

  select * into v_student from public.students
   where student_code = upper(regexp_replace(coalesce(p_student_code, ''), '\s', '', 'g'))
     and deleted_at is null
   for update;  -- two kiosks logging in the same ID at the same moment wait for each other
  if not found then
    raise exception 'ID not found. Check the number on your ID card.';
  end if;
  if v_student.is_blocked then
    raise exception 'This ID is blocked. Please see the operator.';
  end if;

  -- New: only at kiosks of the student's own zone.
  if v_kiosk.operator_id is null or v_student.zone_id is null
     or v_student.zone_id <> v_kiosk.operator_id then
    raise exception 'This ID can''t be used at this kiosk. Please use a kiosk in your own zone, or see the operator.';
  end if;

  -- In a call at another kiosk → don't log in (and don't end that call).
  if exists (select 1 from public.calls
              where student_id = v_student.id and status in ('ringing', 'connected')
                and kiosk_id <> v_kiosk.id) then
    raise exception 'This ID is in a call at another kiosk right now. Please try again after the call ends.';
  end if;

  -- Only one student at a time on THIS kiosk.
  update public.kiosk_sessions
     set ended_at = now(), end_reason = 'new_login'
   where kiosk_id = v_kiosk.id and ended_at is null;

  -- Only one kiosk at a time for THIS student: end the session elsewhere.
  update public.kiosk_sessions
     set ended_at = now(), end_reason = 'other_kiosk'
   where student_id = v_student.id and ended_at is null;

  insert into public.kiosk_sessions (kiosk_id, student_id)
  values (v_kiosk.id, v_student.id)
  returning id into v_session;

  update public.kiosks set last_seen_at = now() where id = v_kiosk.id;

  return json_build_object('session_id', v_session) :: jsonb
         || public.kiosk_student_view(v_student.id) :: jsonb;
end;
$$;

-- Log out students who are on a kiosk that is no longer in their zone
-- (after a student or a kiosk moves). A call already running is not ended.
create function public.end_sessions_outside_zone() returns void
language sql security definer set search_path = '' as $$
  update public.kiosk_sessions ks
     set ended_at = now(), end_reason = 'new_login'
    from public.students s, public.kiosks k
   where ks.ended_at is null and s.id = ks.student_id and k.id = ks.kiosk_id
     and (k.operator_id is null or s.zone_id is null or s.zone_id <> k.operator_id);
$$;
revoke execute on function public.end_sessions_outside_zone() from public, anon, authenticated;


-- 9. Super users: move a student to another zone (balance goes along) --------
create function public.super_set_student_zone(p_student_id uuid, p_zone_id uuid)
returns public.students
language plpgsql security definer set search_path = '' as $$
declare v_row public.students;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can move students to another zone';
  end if;
  perform public.check_student_zone(p_zone_id);

  update public.students set zone_id = p_zone_id
   where id = p_student_id and deleted_at is null
  returning * into v_row;
  if not found then
    raise exception 'Student not found';
  end if;
  perform public.end_sessions_outside_zone();
  return v_row;
end;
$$;
revoke execute on function public.super_set_student_zone(uuid, uuid) from public, anon;
grant execute on function public.super_set_student_zone(uuid, uuid) to authenticated;


-- 10. Moving a kiosk to another zone logs out a student from the old zone ----
-- Same as 20261115103937, plus the log-out.
create or replace function public.set_kiosk_operator(p_kiosk_id uuid, p_operator_id uuid)
returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can assign kiosks';
  end if;
  perform public.check_kiosk_operator(p_operator_id);

  update public.kiosks set operator_id = p_operator_id where id = p_kiosk_id;
  if not found then
    raise exception 'Kiosk not found';
  end if;
  perform public.end_sessions_outside_zone();
  return p_kiosk_id;
end;
$$;


-- 11. Removing a zone: its students move with its kiosks ---------------------
-- Same as 20261116184645, plus: the zone that takes over the kiosks also takes
-- over the students. A zone that still has students can't be removed without one.
create or replace function public.super_remove_zone(p_staff_id uuid, p_move_kiosks_to uuid default null)
returns integer   -- how many kiosks were moved
language plpgsql security definer set search_path = '' as $$
declare
  v_moved    integer := 0;
  v_students integer;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can remove zones';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  if p_move_kiosks_to is not null then
    if p_move_kiosks_to = p_staff_id then
      raise exception 'Choose a different zone to take over the kiosks';
    end if;
    perform public.check_kiosk_operator(p_move_kiosks_to);
  end if;

  select count(*) into v_students from public.students
   where zone_id = p_staff_id and deleted_at is null;
  if v_students > 0 and p_move_kiosks_to is null then
    raise exception 'This zone still has % students. Choose a zone to take over its kiosks and students.', v_students;
  end if;
  if p_move_kiosks_to is not null then
    update public.students set zone_id = p_move_kiosks_to
     where zone_id = p_staff_id and deleted_at is null;
  end if;

  update public.kiosks set operator_id = p_move_kiosks_to where operator_id = p_staff_id;
  get diagnostics v_moved = row_count;
  update public.staff set is_active = false, deleted_at = now(), login_id = null where id = p_staff_id;
  update public.zone_secrets set pin_encrypted = null, pin_set_at = null where staff_id = p_staff_id;
  perform public.end_zone_sessions(p_staff_id);
  perform public.end_sessions_outside_zone();
  return v_moved;
end;
$$;


-- 12. Zone list also shows how many students each zone has -------------------
create or replace function public.super_list_zones() returns json
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can manage zones';
  end if;
  return (
    select coalesce(json_agg(json_build_object(
             'id', s.id, 'login_id', s.login_id, 'name', s.full_name, 'is_active', s.is_active,
             'pin_set', z.pin_encrypted is not null, 'pin_set_at', z.pin_set_at,
             'locked_until', case when z.locked_until > now() then z.locked_until end,
             'kiosks', (select count(*) from public.kiosks k where k.operator_id = s.id),
             'students', (select count(*) from public.students st
                           where st.zone_id = s.id and st.deleted_at is null),
             'created_at', s.created_at)
           order by s.login_id), '[]'::json)
      from public.staff s
      left join public.zone_secrets z on z.staff_id = s.id
     where s.role = 'operator' and s.deleted_at is null);
end;
$$;
