-- History: card events + older contacts (owner, 2026-12-02, branch feature/nfc-cards;
-- correction list items 7 and 9).
--
-- 1. NEW table card_events: what happened to each card, for History → Cards.
--      given   – a card was linked to a student who had none (new card or a freed one)
--      moved   – a card went from one student to another (other_student_* = who lost it)
--      blocked – reported lost or damaged (reason), never usable again
--      freed   – its student was deleted, so the card can be given again
--    Written by a NEW trigger on student_cards, so every way a card changes is caught
--    (give, move, replace, delete) without touching the card functions.
-- 2. Cards that already exist get their 'given' (and 'blocked') rows once.
-- 3. contact_changes (added earlier today) gets the contacts added before contacts became
--    free, copied once from contact_fees, so History → Contacts shows them too.
-- ADDITIVE ONLY: new table, new trigger; existing rows are only read.

-- 1. The log ----------------------------------------------------------------------
create table public.card_events (
  id                  bigint generated always as identity primary key,
  card_uid            text not null,
  event               text not null check (event in ('given', 'moved', 'blocked', 'freed')),
  student_id          uuid references public.students (id),
  student_code        text,
  student_name        text,
  zone_id             uuid references public.staff (id),
  other_student_id    uuid references public.students (id),  -- 'moved': the student who lost the card
  other_student_code  text,
  other_zone_id       uuid references public.staff (id),
  reason              text,                                  -- 'blocked': lost / damaged
  staff_id            uuid references public.staff (id) on delete set null,
  staff_name          text not null,
  created_at          timestamptz not null default now()
);
create index card_events_created on public.card_events (created_at desc);
create index card_events_student on public.card_events (student_id, created_at desc);
create index card_events_other on public.card_events (other_student_id, created_at desc);
create index card_events_zone on public.card_events (zone_id, created_at desc);
create index card_events_card on public.card_events (card_uid, created_at desc);

alter table public.card_events enable row level security;
revoke all on public.card_events from anon;
revoke insert, update, delete, truncate on public.card_events from authenticated;
-- A campus sees events of its own students, also a card moved away from one of them.
create policy "card events read" on public.card_events for select to authenticated
  using (public.is_super_user() or zone_id = public.my_zone_id() or other_zone_id = public.my_zone_id());

create trigger card_events_frozen
  before update or delete on public.card_events
  for each row execute function public.balance_changes_frozen();

-- One event row (helper for the trigger).
create function public.card_event_add(
  p_card_uid text, p_event text, p_student_id uuid, p_other_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_staff public.staff;
  v_s     public.students;
  v_o     public.students;
begin
  select * into v_staff from public.staff where id = auth.uid();
  if p_student_id is not null then select * into v_s from public.students where id = p_student_id; end if;
  if p_other_id is not null then select * into v_o from public.students where id = p_other_id; end if;
  insert into public.card_events (card_uid, event, student_id, student_code, student_name, zone_id,
                                  other_student_id, other_student_code, other_zone_id, reason,
                                  staff_id, staff_name)
  values (p_card_uid, p_event, v_s.id, v_s.student_code, v_s.full_name, v_s.zone_id,
          v_o.id, v_o.student_code, v_o.zone_id, p_reason,
          v_staff.id, coalesce(v_staff.full_name, 'System'));
end;
$$;
revoke execute on function public.card_event_add(text, text, uuid, uuid, text) from public, anon, authenticated;

create function public.log_card_event() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.student_id is not null then
      perform public.card_event_add(new.card_uid, 'given', new.student_id, null, null);
    end if;
    return null;
  end if;
  if new.status = 'blocked' and old.status = 'active' then
    perform public.card_event_add(new.card_uid, 'blocked', old.student_id, null, new.blocked_reason);
  end if;
  if new.student_id is distinct from old.student_id then
    if old.student_id is null then
      perform public.card_event_add(new.card_uid, 'given', new.student_id, null, null);
    elsif new.student_id is null then
      perform public.card_event_add(new.card_uid, 'freed', old.student_id, null, null);
    else
      perform public.card_event_add(new.card_uid, 'moved', new.student_id, old.student_id, null);
    end if;
  end if;
  return null;
end;
$$;
revoke execute on function public.log_card_event() from public, anon, authenticated;

create trigger student_cards_events
  after insert or update of student_id, status on public.student_cards
  for each row execute function public.log_card_event();


-- 2. Cards that exist already: one 'given' row (and 'blocked' if blocked) ----------
insert into public.card_events (card_uid, event, student_id, student_code, student_name, zone_id,
                                staff_id, staff_name, created_at)
select c.card_uid, 'given', s.id, s.student_code, s.full_name, s.zone_id,
       c.assigned_by, coalesce(st.full_name, 'System'), coalesce(c.assigned_at, c.created_at)
  from public.student_cards c
  join public.students s on s.id = c.student_id
  left join public.staff st on st.id = c.assigned_by;

insert into public.card_events (card_uid, event, student_id, student_code, student_name, zone_id,
                                reason, staff_id, staff_name, created_at)
select c.card_uid, 'blocked', s.id, s.student_code, s.full_name, s.zone_id,
       c.blocked_reason, null, 'System', c.blocked_at
  from public.student_cards c
  join public.students s on s.id = c.student_id
 where c.status = 'blocked';


-- 3. Contacts added before they became free (copied once from contact_fees) ---------
-- Undone fees are left out (that contact was taken off again).
insert into public.contact_changes (student_id, student_code, zone_id, slot, action, contact_name, phone,
                                    previous_contact_name, previous_phone, staff_id, staff_name, created_at)
select f.student_id, f.student_code, s.zone_id, f.slot,
       case when f.previous_phone is null and f.corrects_fee_id is null then 'added' else 'changed' end,
       f.contact_name, f.phone, f.previous_contact_name, f.previous_phone, f.staff_id, f.staff_name, f.created_at
  from public.contact_fees f
  join public.students s on s.id = f.student_id
 where not exists (select 1 from public.contact_fee_reversals r
                    where r.fee_id = coalesce(f.corrects_fee_id, f.id));
