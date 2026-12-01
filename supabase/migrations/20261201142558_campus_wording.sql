-- Screen wording: "zone" is called "campus" (owner, 2026-12-01).
-- Only the message text changes. Table, column and function names keep "zone",
-- like the code keeps "HomeBridge" while screens say "Hello Bheta".
-- Each function below is the live definition with only its messages re-worded.

CREATE OR REPLACE FUNCTION public.check_student_zone(p_zone_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_zone_id is null then
    raise exception 'Please choose the student''s campus';
  end if;
  if not exists (select 1 from public.staff
                  where id = p_zone_id and role = 'operator' and deleted_at is null) then
    raise exception 'Campus not found';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_student(p_student_code text, p_full_name text, p_zone_id uuid DEFAULT NULL::uuid)
 RETURNS students
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    raise exception 'Student ID % is already used (it may be in another campus)', v_code;
  end if;

  insert into public.students (student_code, full_name, zone_id)
  values (v_code, trim(p_full_name), v_zone)
  returning * into v_row;
  return v_row;
end;
$function$;

CREATE OR REPLACE FUNCTION public.delete_student(p_student_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Student not found in your campus';
  end if;

  update public.students
     set deleted_at = now(), balance = 0
   where id = p_student_id and deleted_at is null;
  if not found then
    raise exception 'Student not found';
  end if;

  delete from public.student_contacts where student_id = p_student_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_zone_for_update(p_staff_id uuid)
 RETURNS staff
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v public.staff;
begin
  select * into v from public.staff
   where id = p_staff_id and role = 'operator' and deleted_at is null
   for update;
  if not found then
    raise exception 'Campus not found';
  end if;
  return v;
end;
$function$;

CREATE OR REPLACE FUNCTION public.kiosk_student_login(p_student_code text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    raise exception 'This ID can''t be used at this kiosk. Please use a kiosk in your own campus, or see the operator.';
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
$function$;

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
  return v_row;
end;
$function$;

CREATE OR REPLACE FUNCTION public.remove_student_contact(p_student_id uuid, p_slot smallint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Student not found in your campus';
  end if;
  delete from public.student_contacts where student_id = p_student_id and slot = p_slot;
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_staff_active(p_staff_id uuid, p_active boolean, p_move_kiosks_to uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if exists (select 1 from public.staff where id = p_staff_id and role = 'operator') then
    raise exception 'Use the Campuses screen to block or remove a campus';
  end if;
  if not public.is_super_user() then
    raise exception 'Only super users can change staff';
  end if;
  if not exists (select 1 from public.staff where id = p_staff_id) then
    raise exception 'Staff member not found';
  end if;
  if p_active then
    update public.staff set is_active = true where id = p_staff_id;
    return 0;
  end if;
  if p_staff_id = auth.uid() then
    raise exception 'You can''t deactivate yourself';
  end if;
  if not exists (select 1 from public.staff
                  where role = 'super_user' and is_active and id <> p_staff_id) then
    raise exception 'This is the last active super user, so they can''t be deactivated';
  end if;
  update public.staff set is_active = false where id = p_staff_id;
  perform public.end_zone_sessions(p_staff_id);
  return 0;
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_student_blocked(p_student_id uuid, p_blocked boolean, p_reason text DEFAULT NULL::text)
 RETURNS students
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_row public.students;
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Student not found in your campus';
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
$function$;

CREATE OR REPLACE FUNCTION public.set_student_contact(p_student_id uuid, p_slot smallint, p_contact_name text, p_phone text)
 RETURNS student_contacts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    raise exception 'Student not found in your campus';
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
$function$;

CREATE OR REPLACE FUNCTION public.super_create_zone(p_user_id uuid, p_login_id text, p_name text, p_pin text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_id   text := public.clean_zone_id(p_login_id);
  v_name text := trim(coalesce(p_name, ''));
begin
  if not public.is_super_user() then
    raise exception 'Only super users can manage campuses';
  end if;
  if v_id !~ '^[A-Z0-9-]{3,20}$' then
    raise exception 'Campus ID must be 3 to 20 letters, numbers or dashes (e.g. CAMPUS-01)';
  end if;
  if v_name = '' then
    raise exception 'Please enter the campus name';
  end if;
  perform public.check_zone_pin_format(p_pin);
  if exists (select 1 from public.staff where login_id = v_id) then
    raise exception 'Campus ID % is already used. Choose another one.', v_id;
  end if;
  -- Only a fresh hidden zone login, never somebody else's account.
  if not exists (select 1 from auth.users
                  where id = p_user_id and email like 'zone-%@zones.homebridge.invalid')
     or exists (select 1 from public.staff where id = p_user_id) then
    raise exception 'Could not create the campus login. Please try again.';
  end if;

  insert into public.staff (id, full_name, role, is_active, login_id)
  values (p_user_id, v_name, 'operator', true, v_id);
  insert into public.zone_secrets (staff_id, pin_encrypted, pin_set_at)
  values (p_user_id, extensions.pgp_sym_encrypt(p_pin, public.zone_pin_key()), now());
  return p_user_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.super_list_zones()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can manage campuses';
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
$function$;

CREATE OR REPLACE FUNCTION public.super_remove_zone(p_staff_id uuid, p_move_kiosks_to uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_moved    integer := 0;
  v_students integer;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can remove campuses';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  if p_move_kiosks_to is not null then
    if p_move_kiosks_to = p_staff_id then
      raise exception 'Choose a different campus to take over the kiosks';
    end if;
    perform public.check_kiosk_operator(p_move_kiosks_to);
  end if;

  select count(*) into v_students from public.students
   where zone_id = p_staff_id and deleted_at is null;
  if v_students > 0 and p_move_kiosks_to is null then
    raise exception 'This campus still has % students. Choose a campus to take over its kiosks and students.', v_students;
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
$function$;

CREATE OR REPLACE FUNCTION public.super_set_student_zone(p_student_id uuid, p_zone_id uuid)
 RETURNS students
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_row public.students;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can move students to another campus';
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
$function$;

CREATE OR REPLACE FUNCTION public.super_set_zone_blocked(p_staff_id uuid, p_blocked boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can block campuses';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  update public.staff set is_active = not p_blocked where id = p_staff_id;
  if p_blocked then
    perform public.end_zone_sessions(p_staff_id);
  else
    update public.zone_secrets set failed_count = 0, locked_until = null where staff_id = p_staff_id;
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.super_set_zone_pin(p_staff_id uuid, p_pin text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can change campus PINs';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  perform public.check_zone_pin_format(p_pin);
  insert into public.zone_secrets (staff_id) values (p_staff_id) on conflict do nothing;
  update public.zone_secrets
     set pin_encrypted = extensions.pgp_sym_encrypt(p_pin, public.zone_pin_key()),
         pin_set_at = now(), failed_count = 0, locked_until = null
   where staff_id = p_staff_id;
  perform public.end_zone_sessions(p_staff_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.super_update_zone(p_staff_id uuid, p_login_id text, p_name text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_id   text := public.clean_zone_id(p_login_id);
  v_name text := trim(coalesce(p_name, ''));
begin
  if not public.is_super_user() then
    raise exception 'Only super users can manage campuses';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  if v_id !~ '^[A-Z0-9-]{3,20}$' then
    raise exception 'Campus ID must be 3 to 20 letters, numbers or dashes (e.g. CAMPUS-01)';
  end if;
  if v_name = '' then
    raise exception 'Please enter the campus name';
  end if;
  if exists (select 1 from public.staff where login_id = v_id and id <> p_staff_id) then
    raise exception 'Campus ID % is already used. Choose another one.', v_id;
  end if;
  update public.staff set login_id = v_id, full_name = v_name where id = p_staff_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.super_view_zone_pin(p_staff_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v bytea;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can see campus PINs';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  select pin_encrypted into v from public.zone_secrets where staff_id = p_staff_id;
  if v is null then
    raise exception 'No PIN has been set for this campus yet';
  end if;
  return extensions.pgp_sym_decrypt(v, public.zone_pin_key());
end;
$function$;

CREATE OR REPLACE FUNCTION public.update_student(p_student_id uuid, p_student_code text, p_full_name text)
 RETURNS students
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_code text := upper(trim(p_student_code));
  v_row  public.students;
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Student not found in your campus';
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
    raise exception 'Student ID % is already used (it may be in another campus)', v_code;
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
$function$;

CREATE OR REPLACE FUNCTION public.zone_login_check(p_login_id text, p_pin text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_staff public.staff;
  v_sec   public.zone_secrets;
  v_left  integer;
begin
  select * into v_staff from public.staff
   where login_id = public.clean_zone_id(p_login_id) and role = 'operator' and deleted_at is null;
  if not found then
    return json_build_object('ok', false, 'error', 'No campus found with this ID.');
  end if;
  select * into v_sec from public.zone_secrets where staff_id = v_staff.id for update;
  if v_sec.locked_until > now() then
    return json_build_object('ok', false, 'error', format(
      'Too many wrong PINs. Try again in %s minute(s).',
      ceil(extract(epoch from (v_sec.locked_until - now())) / 60)::int));
  end if;
  if not v_staff.is_active then
    return json_build_object('ok', false, 'error', 'This campus ID is blocked. Please contact your super user.');
  end if;
  if v_sec.pin_encrypted is null then
    return json_build_object('ok', false, 'error', 'No PIN has been set for this campus yet. Please contact your super user.');
  end if;

  if coalesce(p_pin, '') = extensions.pgp_sym_decrypt(v_sec.pin_encrypted, public.zone_pin_key()) then
    update public.zone_secrets set failed_count = 0, locked_until = null where staff_id = v_staff.id;
    return json_build_object('ok', true, 'user_id', v_staff.id);
  end if;

  if v_sec.failed_count + 1 >= 5 then
    update public.zone_secrets set failed_count = 0, locked_until = now() + interval '15 minutes'
     where staff_id = v_staff.id;
    return json_build_object('ok', false, 'error', 'Wrong PIN. Too many wrong tries: this campus is locked for 15 minutes.');
  end if;
  update public.zone_secrets set failed_count = failed_count + 1 where staff_id = v_staff.id;
  v_left := 5 - (v_sec.failed_count + 1);
  return json_build_object('ok', false, 'error', format('Wrong PIN. %s tr%s left.', v_left, case when v_left = 1 then 'y' else 'ies' end));
end;
$function$;

