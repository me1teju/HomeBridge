-- Product renamed HomeBridge → Hello Bheta (2026-11-23): only the error text
-- parents can see changes. Both functions are otherwise copied unchanged from
-- 20261119104944_parent_test_call.sql and 20261120122257_ios_voip_push.sql.
-- (create or replace keeps the existing grants.)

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

  update public.parents set push_token = trim(p_token) where id = auth.uid();
  insert into public.test_calls (parent_id) values (auth.uid()) returning id into v_id;
  perform public.request_push(jsonb_build_object('kind', 'test_call', 'id', v_id));
  return v_id;
end;
$$;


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
  update public.parents
     set voip_token = v_voip,
         voip_push_token = case when v_voip is null then null else v_push end,
         push_token = coalesce(v_push, push_token)
   where id = auth.uid();
end;
$$;
revoke execute on function public.parent_set_voip_token(text, text) from public, anon;
