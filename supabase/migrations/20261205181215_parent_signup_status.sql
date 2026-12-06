-- Sign-up number check that RETURNS its answer instead of raising (security audit, 2026-12-05).
--
-- Why: parent_signup_check answers "not a student's contact" by raising an error, and an error
-- undoes everything the call did, including the row that counts the try for the rate limit.
-- So exactly the answers an attacker looks for were never counted (found by
-- scripts/tests/security-audit.sql). parent_signup_status returns {ok, error}, so every try counts.
-- The parent app uses it from this version on; the old function is no longer callable by apps.

create function public.parent_signup_status(p_phone text)
returns json
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_phone text := public.normalize_phone(p_phone);
begin
  perform public.check_lookup_limit('signup-check');  -- raises "Too many tries…" when over the limit
  if v_phone !~ '^\+91[0-9]{10}$' then
    return json_build_object('ok', false, 'error', 'Please enter a 10-digit mobile number');
  end if;
  if exists (select 1 from public.parents where phone = v_phone) then
    return json_build_object('ok', false,
      'error', 'This phone number already has an account. Use "Forgot password" to get in.');
  end if;
  if not exists (
    select 1
    from public.student_contacts c
    join public.students s on s.id = c.student_id
    where c.phone = v_phone and s.deleted_at is null
  ) then
    return json_build_object('ok', false,
      'error', 'This number isn''t added to any student yet. Ask your child''s college office to add it, then try again.');
  end if;
  return json_build_object('ok', true);
end;
$$;
revoke execute on function public.parent_signup_status(text) from public;
grant execute on function public.parent_signup_status(text) to anon, authenticated;

-- The old raising version: apps can no longer call it (register_parent repeats its checks anyway).
revoke execute on function public.parent_signup_check(text) from anon, authenticated;
