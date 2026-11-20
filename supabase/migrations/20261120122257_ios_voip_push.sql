-- iPhone ringing address (2026-11-20).
-- An iPhone only rings for a call through Apple's VoIP push (PushKit → CallKit),
-- which uses its own address ("VoIP token"), separate from the Firebase address
-- (push_token) used for alerts. The iPhone app saves both together with
-- parent_set_voip_token. The VoIP address is used only while push_token is still
-- the one it was saved with: if the parent logs in on another phone (Android or
-- a new iPhone), push_token changes and the old iPhone stops ringing by itself.
-- Android is unchanged: it never sets these columns, so `voip` is always null
-- for Android parents and the push function sends exactly what it sent before.

alter table public.parents
  add column voip_token text,       -- iPhone PushKit address
  add column voip_push_token text;  -- the push_token it belongs to

-- The VoIP address of a parent, only while it belongs to their current phone.
create function public.parent_voip_token(p public.parents)
returns text
language sql immutable set search_path = '' as $$
  select case when p.voip_token is not null and p.voip_push_token = p.push_token
              then p.voip_token end;
$$;
revoke execute on function public.parent_voip_token(public.parents) from public, anon, authenticated;

-- iPhone app: save this phone's VoIP address together with its Firebase address
-- (saved as push_token too, so both point at the same phone). Empty = forget it.
-- The same iPhone can't stay the ringing phone of a parent who logged out on it.
create function public.parent_set_voip_token(p_voip_token text, p_push_token text)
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
    raise exception 'This phone can''t receive calls yet. Allow notifications for HomeBridge, then try again.';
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
grant execute on function public.parent_set_voip_token(text, text) to authenticated;

-- The claim functions below return what they returned before, plus `voip`
-- (iPhone address, or null) / `ios_tokens` (Firebase addresses of iPhones).

create or replace function public.claim_incoming_call_push(p_participant_id uuid)
returns json
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.call_participants cp set push_sent_at = now()
     where cp.id = p_participant_id and cp.push_sent_at is null and cp.outcome = 'ringing'
    returning cp.call_id, cp.phone
  )
  select json_build_object('token', p.push_token, 'call_id', c.id, 'call_type', c.call_type,
                           'student_name', s.full_name, 'voip', public.parent_voip_token(p))
    from claimed
    join public.calls c on c.id = claimed.call_id and c.status in ('ringing', 'connected')
    join public.students s on s.id = c.student_id
    join public.parents p on p.phone = claimed.phone and p.push_token is not null;
$$;

create or replace function public.claim_call_end_push(p_call_id uuid)
returns json
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.calls set end_push_sent_at = now()
     where id = p_call_id and end_push_sent_at is null and status <> 'ringing'
    returning id, status
  )
  select json_build_object('call_id', claimed.id, 'status', claimed.status,
           'tokens', coalesce((select json_agg(p.push_token)
                                 from public.call_participants cp
                                 join public.parents p on p.phone = cp.phone and p.push_token is not null
                                where cp.call_id = claimed.id), '[]'::json),
           'ios_tokens', coalesce((select json_agg(p.push_token)
                                 from public.call_participants cp
                                 join public.parents p on p.phone = cp.phone and p.push_token is not null
                                where cp.call_id = claimed.id
                                  and public.parent_voip_token(p) is not null), '[]'::json))
    from claimed;
$$;

create or replace function public.claim_participant_end_push(p_participant_id uuid)
returns json
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.call_participants set end_push_sent_at = now()
     where id = p_participant_id and end_push_sent_at is null and outcome <> 'ringing'
    returning call_id, phone, outcome
  )
  select json_build_object('token', p.push_token, 'call_id', claimed.call_id,
                           'status', case when claimed.outcome = 'joined' then 'connected' else 'missed' end,
                           'voip', public.parent_voip_token(p))
    from claimed
    join public.parents p on p.phone = claimed.phone and p.push_token is not null;
$$;

create or replace function public.claim_test_call_push(p_test_id uuid)
returns json
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.test_calls set push_sent_at = now()
     where id = p_test_id and push_sent_at is null and created_at > now() - interval '2 minutes'
    returning id, parent_id
  )
  select json_build_object('token', p.push_token, 'test_id', claimed.id, 'voip', public.parent_voip_token(p))
    from claimed
    join public.parents p on p.id = claimed.parent_id and p.push_token is not null;
$$;
