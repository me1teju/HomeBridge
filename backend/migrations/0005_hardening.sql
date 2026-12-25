-- Security hardening (2026-12-26 review).

-- ---- A recharge sent twice is added once ----
-- The app numbers each recharge. If the reply is lost and the same request
-- arrives again, the first answer is given back and no money is added.
create table public.recharge_requests (
    staff_id uuid not null,
    request_id uuid not null,
    student_id uuid not null,
    amount integer not null,
    result jsonb,
    created_at timestamptz not null default now(),
    primary key (staff_id, request_id)
);
alter table public.recharge_requests enable row level security;
revoke all on public.recharge_requests from anon, authenticated;
create policy server on public.recharge_requests for all to service_role using (true) with check (true);

create function public.campus_recharge_once(p_request_id uuid, p_student_id uuid, p_uid text, p_amount integer)
    returns jsonb
    language plpgsql security definer
    set search_path = ''
    as $$
declare
  v_caller public.staff := public.card_caller();
  v_before public.recharge_requests;
  v_result jsonb;
begin
  if v_caller.id is null then
    -- Refused there, with its own message; nothing is recorded.
    return public.campus_recharge_by_card(p_student_id, p_uid, p_amount);
  end if;
  -- A second copy arriving at the same moment waits here for the first.
  insert into public.recharge_requests (staff_id, request_id, student_id, amount)
  values (v_caller.id, p_request_id, p_student_id, p_amount)
  on conflict do nothing;
  if not found then
    select * into v_before from public.recharge_requests
     where staff_id = v_caller.id and request_id = p_request_id;
    if v_before.student_id <> p_student_id or v_before.amount <> p_amount then
      raise exception 'This recharge was already sent for something else. Please start again.';
    end if;
    return v_before.result;
  end if;
  -- An error here also undoes the row above, so the same request may be retried.
  v_result := public.campus_recharge_by_card(p_student_id, p_uid, p_amount);
  update public.recharge_requests set result = v_result
   where staff_id = v_caller.id and request_id = p_request_id;
  return v_result;
end;
$$;
revoke all on function public.campus_recharge_once(uuid, uuid, text, integer) from public;
grant execute on function public.campus_recharge_once(uuid, uuid, text, integer) to authenticated;

-- ---- Switching a kiosk off also logs its student out ----
create function public.end_sessions_of_disabled_kiosk() returns trigger
    language plpgsql security definer
    set search_path = ''
    as $$
begin
  update public.kiosk_sessions
     set ended_at = now(), end_reason = 'logout'
   where kiosk_id = new.id and ended_at is null;
  return new;
end;
$$;
revoke all on function public.end_sessions_of_disabled_kiosk() from public;

create trigger kiosks_end_sessions_when_disabled
    after update of is_enabled on public.kiosks
    for each row when (old.is_enabled and not new.is_enabled)
    execute function public.end_sessions_of_disabled_kiosk();
