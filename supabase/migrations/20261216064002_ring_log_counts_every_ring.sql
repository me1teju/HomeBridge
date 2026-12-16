-- The ring limit counts every ring, also re-rings of someone who answered earlier in the call
-- (security audit run 2, lead 6, 2026-12-16).
-- Before: unanswered_rings() counted call_participants rows that were never answered
-- (meter_started_at is null). Once a family member had answered once in a call, their row kept
-- meter_started_at, so the kiosk could "Add" them again and again (one ring every 45 s, or right
-- after each decline) for as long as the call lasted, and none of those rings counted.
-- Now: every ring is one row in call_rings (written by a trigger when a family member is rung or
-- rung again), and answering marks that ring answered. The limit is unchanged: at most 5
-- UNANSWERED rings from the same student to the same contact in 10 minutes.
-- (call_participants.rings is no longer used for the limit; it is left in place.)

create table public.call_rings (
  id             bigint generated always as identity primary key,
  participant_id uuid not null references public.call_participants (id) on delete cascade,
  student_id     uuid not null,
  phone          text not null,
  rung_at        timestamptz not null default now(),
  answered_at    timestamptz
);
create index call_rings_student_phone on public.call_rings (student_id, phone, rung_at desc);
create index call_rings_participant on public.call_rings (participant_id);
alter table public.call_rings enable row level security;
revoke all on public.call_rings from anon, authenticated;
-- No policies: only the server functions below use this table.

-- A family member is rung (new row) or rung again (outcome back to 'ringing' with a new
-- invited_at): one ring. They answer (a new meter starts): their open ring is answered.
create function public.log_call_ring() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT'
     or (new.outcome = 'ringing' and (old.outcome is distinct from 'ringing'
                                      or new.invited_at is distinct from old.invited_at)) then
    insert into public.call_rings (participant_id, student_id, phone, rung_at)
    select new.id, c.student_id, new.phone, new.invited_at
      from public.calls c where c.id = new.call_id;
  end if;
  if tg_op = 'UPDATE' and new.meter_started_at is not null
     and new.meter_started_at is distinct from old.meter_started_at then
    update public.call_rings set answered_at = new.meter_started_at
     where participant_id = new.id and answered_at is null;
  end if;
  return null;
end;
$$;
revoke execute on function public.log_call_ring() from public, anon, authenticated;

create trigger call_participants_ring_log
  after insert or update of outcome, invited_at, meter_started_at on public.call_participants
  for each row execute function public.log_call_ring();

-- Rings of the last 10 minutes, so the limit is right from the moment this goes live
-- (a never-answered row stands for `rings` rings, as the old count had it).
insert into public.call_rings (participant_id, student_id, phone, rung_at, answered_at)
select cp.id, c.student_id, cp.phone, cp.invited_at, cp.meter_started_at
  from public.call_participants cp join public.calls c on c.id = cp.call_id
  cross join lateral generate_series(1, case when cp.meter_started_at is null then greatest(cp.rings, 1) else 1 end)
 where cp.invited_at > now() - interval '10 minutes';

-- Same name, same answer shape: now counts rows of call_rings.
create or replace function public.unanswered_rings(p_student_id uuid, p_phone text)
returns table (rings bigint, retry_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select count(*), min(r.rung_at) + interval '10 minutes'
    from public.call_rings r
   where r.student_id = p_student_id
     and r.phone = p_phone
     and r.rung_at > now() - interval '10 minutes'
     and r.answered_at is null;
$$;
-- (grants unchanged: server-only)

-- Old rings are deleted every night (only the last 10 minutes are ever counted).
select cron.schedule('clean-call-rings', '43 3 * * *',
  $$delete from public.call_rings where rung_at < now() - interval '1 day'$$);
