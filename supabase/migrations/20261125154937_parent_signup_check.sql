-- New parent sign-up screen (owner, 2026-11-25): mobile number, email, password,
-- then "Get sign-up code". Before any email is sent, the app asks the server
-- whether this number may sign up. Afterwards the app saves the number without
-- asking for a name: the name the college office gave this contact is used.

-- 1. "Can this number sign up?" Callable before logging in (like parent_email_exists).
--    Raises a plain-English message when it can't; returns true when it can.
--    It only says yes/no for one number at a time and reveals no names.
create function public.parent_signup_check(p_phone text)
returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_phone text := public.normalize_phone(p_phone);
begin
  if v_phone !~ '^\+91[0-9]{10}$' then
    raise exception 'Please enter a 10-digit mobile number';
  end if;
  if exists (select 1 from public.parents where phone = v_phone) then
    raise exception 'This phone number already has an account. Use "Forgot password" to get in.';
  end if;
  if not exists (
    select 1
    from public.student_contacts c
    join public.students s on s.id = c.student_id
    where c.phone = v_phone and s.deleted_at is null
  ) then
    raise exception 'This number isn''t added to any student yet. Ask your child''s college office to add it, then try again.';
  end if;
  return true;
end;
$$;
revoke execute on function public.parent_signup_check(text) from public;
grant execute on function public.parent_signup_check(text) to anon, authenticated;

-- 2. register_parent: same as 20261125154307_parent_signup_needs_contact.sql, but the
--    name may be left empty: then the contact name the office typed is used
--    (lowest contact slot of a student who isn't deleted). Older apps still send a name.
create or replace function public.register_parent(p_phone text, p_full_name text)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_user  auth.users;
  v_phone text := public.normalize_phone(p_phone);
  v_name  text := trim(coalesce(p_full_name, ''));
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
  if exists (select 1 from public.parents where phone = v_phone) then
    raise exception 'This phone number already has an account. Use "Forgot password" to get in.';
  end if;
  if not exists (
    select 1
    from public.student_contacts c
    join public.students s on s.id = c.student_id
    where c.phone = v_phone and s.deleted_at is null
  ) then
    raise exception 'This number isn''t added to any student yet. Ask your child''s college office to add it, then try again.';
  end if;
  if v_name = '' then
    select trim(c.contact_name) into v_name
    from public.student_contacts c
    join public.students s on s.id = c.student_id
    where c.phone = v_phone and s.deleted_at is null
    order by c.slot, s.created_at
    limit 1;
  end if;
  if coalesce(v_name, '') = '' then
    v_name := 'Parent';
  end if;

  insert into public.parents (id, phone, email, full_name)
  values (v_user.id, v_phone, v_user.email, v_name);
  return json_build_object('ok', true);
end;
$$;
