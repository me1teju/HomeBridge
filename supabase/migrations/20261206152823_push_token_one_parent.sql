-- Security audit run 1 (2026-12-06), finding "push address not revoked on logout or shared".
-- A phone's Firebase push address stayed on a parent's row after they logged out, and the same
-- address could sit on two parents' rows (e.g. parent B logs in on parent A's old phone). That phone
-- then kept ringing with A's calls and showing "Missed call from <student>".
-- Server side of the fix: a push address belongs to ONE parent at a time. Saving it for one parent
-- (parent_set_push_token, parent_start_test_call) removes it from every other parent, like
-- parent_set_voip_token already does for iPhone addresses. The app also clears its own address when
-- the parent logs out (parent_set_push_token(null), apps/parent/src/lib/auth.tsx).
-- Both functions are otherwise unchanged (create or replace keeps the grants).

create or replace function public.parent_set_push_token(p_token text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_token text := nullif(trim(coalesce(p_token, '')), '');
begin
  if not exists (select 1 from public.parents where id = auth.uid()) then
    raise exception 'Parent account not found';
  end if;
  -- New: this phone now belongs to this parent only.
  if v_token is not null then
    update public.parents set push_token = null where push_token = v_token and id <> auth.uid();
  end if;
  update public.parents set push_token = v_token where id = auth.uid();
end;
$$;

create or replace function public.parent_start_test_call(p_token text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if not exists (select 1 from public.parents where id = auth.uid()) then
    raise exception 'Parent account not found';
  end if;
  if nullif(trim(coalesce(p_token, '')), '') is null then
    raise exception 'This phone can''t receive calls yet. Allow notifications for Hello Bheta, then try again.';
  end if;
  if exists (select 1 from public.test_calls
              where parent_id = auth.uid() and created_at > now() - interval '30 seconds') then
    raise exception 'A test call is already on its way. Please wait 30 seconds before trying again.';
  end if;

  -- New: this phone now belongs to this parent only.
  update public.parents set push_token = null where push_token = trim(p_token) and id <> auth.uid();
  update public.parents set push_token = trim(p_token) where id = auth.uid();
  insert into public.test_calls (parent_id) values (auth.uid()) returning id into v_id;
  perform public.request_push(jsonb_build_object('kind', 'test_call', 'id', v_id));
  return v_id;
end;
$$;
