-- Security audit, second pass (2026-12-06). Test: scripts/tests/security-audit-2.sql.
--   1. Three tables still let app logins TRUNCATE (empty the whole table, which skips
--      the read rules). Only reading is allowed now, and the balance log can't be emptied.
--   2. New tables and functions start CLOSED: Supabase's default gave anon and
--      authenticated every right on anything new. From now on each migration grants
--      what the apps need on purpose (grant select / grant execute ... to authenticated).
--   3. Kiosk pairing counts wrong codes per network (10 in 10 minutes), so one person
--      can't block pairing for everyone; all networks together allow 200.
--   4. Authenticator codes for super users (two-step login, Super app):
--      staff_mfa_ok() is true when the login used an authenticator code (aal2), or
--      while the person has no authenticator yet and super_mfa_required() is false.
--      Once a super user has set one up, their password alone gives no super-user
--      rights. When every super user has one, a one-line migration makes
--      super_mfa_required() return true (then it is required for everyone).
--      Lost the phone with the authenticator? Delete the factor with SQL:
--        delete from auth.mfa_factors where user_id = '<super user id>';
--      Then they log in with their password and set up a new one.

-- ---------- 1. No TRUNCATE (or other extra rights) for app logins ----------
revoke all on public.balance_changes, public.balance_checks, public.test_calls from anon, authenticated;
grant select on public.balance_changes, public.balance_checks, public.test_calls to authenticated;

-- The balance log can never be emptied, not even by a mistake on the server.
create trigger balance_changes_no_truncate
  before truncate on public.balance_changes
  for each statement execute function public.balance_changes_frozen();

-- ---------- 2. New objects start closed ----------
-- (Objects made by migrations belong to "postgres".) Functions: PUBLIC's right is
-- global in Postgres, so that line has no "in schema".
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;
alter default privileges for role postgres revoke execute on functions from public;

-- ---------- 3. Kiosk pairing: wrong codes counted per network ----------
create or replace function public.pair_kiosk(p_code text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kiosk public.kiosks;
  v_code  text := regexp_replace(coalesce(p_code, ''), '[^0-9]', '', 'g');
  v_key   text := 'pair-ip:' || coalesce(public.request_ip(), 'unknown');
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  if public.is_staff() then
    raise exception 'Staff accounts can''t be used as a kiosk';
  end if;

  -- Too many wrong codes from this network (10), or from everyone together (200)?
  -- Returned (not raised), like every limited check here.
  if not public.throttle_ok(v_key, 10, interval '10 minutes', true)
     or (select count(*) from public.kiosk_pair_failures
          where created_at > now() - interval '10 minutes') >= 200 then
    return json_build_object('ok', false,
      'error', 'Too many wrong codes. Wait 10 minutes and try again.');
  end if;

  select * into v_kiosk from public.kiosks
   where pair_code_hash = encode(extensions.digest(v_code, 'sha256'), 'hex')
     and pair_code_expires_at > now()
   for update;
  if not found then
    -- Returned (not raised), so these failure rows are saved.
    insert into public.kiosk_pair_failures (auth_uid) values (auth.uid());
    perform public.throttle_note(v_key, false);
    return json_build_object('ok', false,
      'error', 'Wrong or expired code. Ask a super user for a new one.');
  end if;

  if not v_kiosk.is_enabled then
    return json_build_object('ok', false, 'error', 'This kiosk is switched off.');
  end if;

  -- One phone = one kiosk: free this phone from any other kiosk first.
  update public.kiosks set auth_user_id = null where auth_user_id = auth.uid();
  update public.kiosks
     set auth_user_id = auth.uid(),
         paired_at = now(),
         last_seen_at = now(),
         pair_code_hash = null,
         pair_code_expires_at = null
   where id = v_kiosk.id;

  return json_build_object('ok', true, 'kiosk_id', v_kiosk.id, 'kiosk_name', v_kiosk.name);
end;
$$;

-- ---------- 4. Authenticator codes for super users ----------
-- The switch: false = only super users who have set up an authenticator must use it.
create or replace function public.super_mfa_required()
returns boolean
language sql
immutable
set search_path = ''
as $$ select false $$;

create or replace function public.staff_mfa_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
      or (not public.super_mfa_required()
          and not exists (select 1 from auth.mfa_factors f
                           where f.user_id = auth.uid() and f.status = 'verified'));
$$;

revoke execute on function public.super_mfa_required() from public, anon, authenticated;
revoke execute on function public.staff_mfa_ok() from public, anon, authenticated;

create or replace function public.is_super_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.staff
    where id = auth.uid() and role = 'super_user' and is_active
  ) and public.staff_mfa_ok();
$$;

-- is_staff() stays "is this login a staff member at all" (used to REFUSE staff in the
-- kiosk and parent apps). is_admin() is the one that GIVES rights.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.staff
    where id = auth.uid() and is_active
      and (role <> 'super_user' or public.staff_mfa_ok())
  );
$$;

-- These functions look up the caller's staff row themselves; a super user without
-- the authenticator code now gets no row, like a stranger. (Bodies otherwise unchanged.)

CREATE OR REPLACE FUNCTION public.card_caller()
 RETURNS staff
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select * from public.staff
   where id = auth.uid() and is_active and deleted_at is null and role in ('operator', 'super_user')
     and (role <> 'super_user' or public.staff_mfa_ok());
$function$

;

CREATE OR REPLACE FUNCTION public.revert_recharge(p_recharge_id bigint, p_reason text DEFAULT NULL::text)
 RETURNS recharge_reversals
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_staff    public.staff;
  v_recharge public.recharges;
  v_student  public.students;
  v_row      public.recharge_reversals;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active
                                    and (role <> 'super_user' or public.staff_mfa_ok());
  if not found then
    raise exception 'Only operators can undo recharges';
  end if;

  select * into v_recharge from public.recharges where id = p_recharge_id for update;
  if not found then
    raise exception 'Recharge not found';
  end if;

  if exists (select 1 from public.recharge_reversals where recharge_id = p_recharge_id) then
    raise exception 'This recharge has already been undone';
  end if;

  if v_staff.role <> 'super_user' and v_recharge.staff_id is distinct from v_staff.id then
    raise exception 'You can only undo recharges you made yourself';
  end if;

  if now() - v_recharge.created_at > interval '15 minutes' then
    raise exception 'Too late: a recharge can only be undone within 15 minutes';
  end if;

  select * into v_student from public.students where id = v_recharge.student_id for update;
  if v_student.balance < v_recharge.amount then
    raise exception 'Can''t undo: the student has already used some of these tokens (balance is %)',
      v_student.balance;
  end if;

  update public.students
     set balance = balance - v_recharge.amount
   where id = v_student.id
  returning * into v_student;

  insert into public.recharge_reversals (recharge_id, staff_id, staff_name, amount, new_balance, reason)
  values (v_recharge.id, v_staff.id, v_staff.full_name, v_recharge.amount, v_student.balance,
          nullif(trim(p_reason), ''))
  returning * into v_row;
  return v_row;
end;
$function$

;

CREATE OR REPLACE FUNCTION public.revert_contact_fee(p_fee_id bigint)
 RETURNS contact_fee_reversals
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_staff    public.staff;
  v_fee      public.contact_fees;
  v_student  public.students;
  v_current  public.student_contacts;
  v_restored boolean := false;
  v_row      public.contact_fee_reversals;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active
                                    and (role <> 'super_user' or public.staff_mfa_ok());
  if not found then
    raise exception 'Only operators can undo contact fees';
  end if;

  select * into v_fee from public.contact_fees where id = p_fee_id for update;
  if not found then
    raise exception 'Contact fee not found';
  end if;
  if v_fee.corrects_fee_id is not null then
    raise exception 'This was a free number fix. Undo the original contact fee instead';
  end if;
  if exists (select 1 from public.contact_fee_reversals where fee_id = p_fee_id) then
    raise exception 'This contact fee has already been undone';
  end if;
  if v_staff.role <> 'super_user' and v_fee.staff_id is distinct from v_staff.id then
    raise exception 'You can only undo contact fees you charged yourself';
  end if;
  if now() - v_fee.created_at > interval '5 minutes' then
    raise exception 'Too late: a contact fee can only be undone within 5 minutes';
  end if;
  if exists (select 1 from public.contact_fees f
              where f.student_id = v_fee.student_id and f.slot = v_fee.slot
                and f.corrects_fee_id is null and f.created_at > v_fee.created_at
                and not exists (select 1 from public.contact_fee_reversals r where r.fee_id = f.id)) then
    raise exception 'Contact % was changed again after this. Undo the newer change first', v_fee.slot;
  end if;

  update public.students set balance = balance + v_fee.amount
   where id = v_fee.student_id
  returning * into v_student;

  -- Put the slot back, if it still holds the contact this fee added (or its fixed number).
  select * into v_current from public.student_contacts
   where student_id = v_fee.student_id and slot = v_fee.slot;
  if found and (v_current.phone = v_fee.phone
                or exists (select 1 from public.contact_fees c
                            where c.corrects_fee_id = v_fee.id and c.phone = v_current.phone)) then
    if v_fee.previous_phone is not null
       and not exists (select 1 from public.student_contacts
                        where student_id = v_fee.student_id and phone = v_fee.previous_phone
                          and slot <> v_fee.slot) then
      update public.student_contacts
         set contact_name = v_fee.previous_contact_name, phone = v_fee.previous_phone
       where id = v_current.id;
    else
      delete from public.student_contacts where id = v_current.id;
    end if;
    v_restored := true;
  end if;

  insert into public.contact_fee_reversals (fee_id, staff_id, staff_name, amount, new_balance, contact_removed)
  values (v_fee.id, v_staff.id, v_staff.full_name, v_fee.amount, v_student.balance, v_restored)
  returning * into v_row;
  return v_row;
end;
$function$

;

CREATE OR REPLACE FUNCTION public.set_student_contact(p_student_id uuid, p_slot smallint, p_contact_name text, p_phone text)
 RETURNS student_contacts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_phone   text := public.normalize_phone(p_phone);
  v_staff   public.staff;
  v_student public.students;
  v_old     public.student_contacts;
  v_row     public.student_contacts;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active
                                    and (role <> 'super_user' or public.staff_mfa_ok());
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

  if not (found and v_old.phone = v_phone) then
    -- A new number (empty slot or a different number): free, logged.
    insert into public.contact_changes (student_id, student_code, zone_id, slot, action, contact_name, phone,
                                        previous_contact_name, previous_phone, staff_id, staff_name)
    values (p_student_id, v_student.student_code, v_student.zone_id, p_slot,
            case when v_old.phone is null then 'added' else 'changed' end,
            trim(p_contact_name), v_phone, v_old.contact_name, v_old.phone, v_staff.id, v_staff.full_name);
  end if;

  insert into public.student_contacts (student_id, slot, contact_name, phone)
  values (p_student_id, p_slot, trim(p_contact_name), v_phone)
  on conflict (student_id, slot)
    do update set contact_name = excluded.contact_name, phone = excluded.phone
  returning * into v_row;
  return v_row;
end;
$function$

;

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
$function$

;
