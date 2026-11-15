-- =====================================================================
-- Lets the admin app tell "unknown email" apart from "wrong password",
-- and only send password-reset codes to real staff emails.
--
-- Trade-off (owner's decision, 2026-11-15): anyone can ask "is this an
-- active staff email?" and get yes/no. It reveals nothing else.
-- To undo: revoke execute on this function from anon.
-- =====================================================================
create function public.staff_email_exists(p_email text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from auth.users u
    join public.staff s on s.id = u.id
    where lower(u.email) = lower(trim(p_email)) and s.is_active
  );
$$;

revoke execute on function public.staff_email_exists(text) from public;
grant execute on function public.staff_email_exists(text) to anon, authenticated;
