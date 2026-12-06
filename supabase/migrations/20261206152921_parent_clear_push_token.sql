-- Security audit run 1 (2026-12-06), finding "push address not revoked on logout".
-- At logout the parent app forgets THIS phone's push address, so a logged-out phone stops ringing.
-- It only clears the address if it is still this phone's: when the parent logged in on another phone,
-- the row already holds the NEW phone's address, and that one must keep ringing.

create function public.parent_clear_push_token(p_token text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.parents set push_token = null
   where id = auth.uid() and push_token = trim(coalesce(p_token, ''));
end;
$$;
revoke execute on function public.parent_clear_push_token(text) from public, anon;
grant execute on function public.parent_clear_push_token(text) to authenticated;
