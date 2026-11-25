-- Parent sign-up only for numbers a student has as a contact (owner, 2026-11-25).
-- A new parent account can be made only if the phone number is a contact of at
-- least one student who isn't deleted. Accounts that already exist are not touched.
-- Same function as in 20261115131922_parent_access.sql plus the contact check.
-- `create or replace` keeps the existing grants (authenticated only).

create or replace function public.register_parent(p_phone text, p_full_name text)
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
  -- New (2026-11-25): the number must be a contact of a student who isn't deleted.
  if not exists (
    select 1
    from public.student_contacts c
    join public.students s on s.id = c.student_id
    where c.phone = v_phone and s.deleted_at is null
  ) then
    raise exception 'This number isn''t added to any student yet. Ask your child''s college office to add it, then try again.';
  end if;

  insert into public.parents (id, phone, email, full_name)
  values (v_user.id, v_phone, v_user.email, trim(p_full_name));
  return json_build_object('ok', true);
end;
$$;
