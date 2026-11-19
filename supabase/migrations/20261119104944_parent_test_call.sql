-- Test call for the parent app's "Get ready for calls" setup (2026-11-19).
-- The parent taps "Ring my phone": the server sends a ringing message through
-- Firebase exactly like a real call (same push function, same priority), so if
-- the test rings, real calls will ring too. It costs nothing and no student is
-- involved. Answering it marks it answered (so we can see which phones passed).
--   parent_start_test_call(token) → test_calls row + push { kind: 'test_call' }
--   claim_test_call_push(id)      → the push function sends it once (service role)
--   parent_answer_test_call(id)   → the phone answered it

create table public.test_calls (
  id           uuid primary key default gen_random_uuid(),
  parent_id    uuid not null references public.parents (id) on delete cascade,
  created_at   timestamptz not null default now(),
  push_sent_at timestamptz,   -- claimed by the push function (sent once)
  answered_at  timestamptz
);
create index test_calls_parent on public.test_calls (parent_id, created_at desc);

alter table public.test_calls enable row level security;
revoke insert, update, delete on public.test_calls from anon, authenticated;
create policy "parents see their own test calls" on public.test_calls
  for select to authenticated using (parent_id = auth.uid());


-- Parent: ring my phone. p_token = this phone's push address right now
-- (saved first, so the test really goes to THIS phone).
create function public.parent_start_test_call(p_token text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if not exists (select 1 from public.parents where id = auth.uid()) then
    raise exception 'Parent account not found';
  end if;
  if nullif(trim(coalesce(p_token, '')), '') is null then
    raise exception 'This phone can''t receive calls yet. Allow notifications for HomeBridge, then try again.';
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


-- Push function (service role only): send each test call once, within 2 minutes.
create function public.claim_test_call_push(p_test_id uuid)
returns json
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.test_calls set push_sent_at = now()
     where id = p_test_id and push_sent_at is null and created_at > now() - interval '2 minutes'
    returning id, parent_id
  )
  select json_build_object('token', p.push_token, 'test_id', claimed.id)
    from claimed
    join public.parents p on p.id = claimed.parent_id and p.push_token is not null;
$$;


-- Parent: the test call was answered on this phone.
create function public.parent_answer_test_call(p_test_id uuid)
returns void
language sql security definer set search_path = '' as $$
  update public.test_calls set answered_at = coalesce(answered_at, now())
   where id = p_test_id and parent_id = auth.uid();
$$;


revoke execute on function public.parent_start_test_call(text) from public, anon;
grant execute on function public.parent_start_test_call(text) to authenticated;
revoke execute on function public.claim_test_call_push(uuid) from public, anon, authenticated;
grant execute on function public.claim_test_call_push(uuid) to service_role;
revoke execute on function public.parent_answer_test_call(uuid) from public, anon;
grant execute on function public.parent_answer_test_call(uuid) to authenticated;
