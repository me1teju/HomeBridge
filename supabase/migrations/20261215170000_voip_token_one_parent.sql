-- iPhone: a phone's push address belongs to one parent at a time (2026-12-15).
-- The Android path (parent_set_push_token) already took the address away from any
-- other parent (20261206152823), but the iPhone path (parent_set_voip_token) only
-- moved the VoIP address. So after parent A used an iPhone and parent B then logged
-- in on it, A's calls still went to that iPhone through Firebase (A has no VoIP
-- address any more, so the server falls back to Firebase): the owner, logged in as
-- Nikhil, got Haranath's calls, and Haranath's own phone didn't ring.
create or replace function public.parent_set_voip_token(p_voip_token text, p_push_token text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_voip text := nullif(trim(coalesce(p_voip_token, '')), '');
  v_push text := nullif(trim(coalesce(p_push_token, '')), '');
begin
  if not exists (select 1 from public.parents where id = auth.uid()) then
    raise exception 'Parent account not found';
  end if;
  if v_voip is not null and v_push is null then
    raise exception 'This phone can''t receive calls yet. Allow notifications for Hello Bheta, then try again.';
  end if;
  if v_voip is not null then
    update public.parents set voip_token = null, voip_push_token = null
     where voip_token = v_voip and id <> auth.uid();
  end if;
  -- New: this phone's Firebase address now belongs to this parent only.
  if v_push is not null then
    update public.parents set push_token = null, voip_token = null, voip_push_token = null
     where push_token = v_push and id <> auth.uid();
  end if;
  update public.parents
     set voip_token = v_voip,
         voip_push_token = case when v_voip is null then null else v_push end,
         push_token = coalesce(v_push, push_token)
   where id = auth.uid();
end;
$$;
revoke execute on function public.parent_set_voip_token(text, text) from public, anon;
grant execute on function public.parent_set_voip_token(text, text) to authenticated;

-- Clean up addresses already shared: an iPhone's Firebase address stays only with the
-- parent whose VoIP registration uses it now (the latest login on that iPhone).
update public.parents p
   set push_token = null
 where p.push_token is not null
   and exists (select 1 from public.parents q
                where q.id <> p.id and q.voip_token is not null and q.voip_push_token = p.push_token);
