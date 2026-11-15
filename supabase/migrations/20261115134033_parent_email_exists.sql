-- Forgot password (parent app): check the email belongs to a parent account
-- BEFORE sending a code, and say so if not (same behaviour as the admin app,
-- owner's decision 2026-11-15). Returns only true/false.
create function public.parent_email_exists(p_email text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from auth.users u
    join public.parents p on p.id = u.id
    where lower(u.email) = lower(trim(p_email))
  );
$$;

revoke execute on function public.parent_email_exists(text) from public;
grant execute on function public.parent_email_exists(text) to anon, authenticated;
