-- Recharge only with the student's card (owner, 2026-12-02, branch feature/nfc-cards;
-- correction list items 2 and 3).
--
-- NEW function recharge_student_by_card(student, card, amount): recharges only when that card
-- is the student's ACTIVE card. A free, blocked, another student's or another campus's card is
-- refused. A student with no card can't be recharged this way at all.
-- It hands the actual recharge to the existing recharge_student(), so the amount check
-- (50 / 100 / 200), the campus check, the recharges row, the 15-minute undo and the balance log
-- ('recharge') all stay exactly as they are.
--
-- ADDITIVE ONLY. The old recharge_student(code, amount) stays callable for now, so the apps
-- already installed on campus phones keep working. A later migration takes it away from the
-- apps once the new Campus and Super builds are installed (owner decides when).

create function public.recharge_student_by_card(p_student_id uuid, p_uid text, p_amount integer)
returns public.recharges
language plpgsql security definer set search_path = '' as $$
declare
  v_caller  public.staff := public.card_caller();
  v_uid     text := public.normalize_card_uid(p_uid);
  v_card    public.student_cards;
  v_student public.students;
begin
  if v_caller.id is null then
    raise exception 'Only campus teams and super users can recharge';
  end if;
  if v_uid !~ '^[0-9A-F]{8}([0-9A-F]{6})?$' then
    raise exception 'This card can''t be read. Please tap it again.';
  end if;

  select * into v_student from public.students where id = p_student_id and deleted_at is null;
  if v_student.id is null
     or (v_caller.role <> 'super_user' and v_student.zone_id is distinct from v_caller.id) then
    raise exception 'Student not found in your campus';
  end if;

  select * into v_card from public.student_cards where card_uid = v_uid;
  if v_card.status = 'blocked' then
    raise exception 'This card was reported lost or damaged and can''t be used. Use the student''s new card.';
  end if;
  if v_card.student_id is distinct from p_student_id then
    if not exists (select 1 from public.student_cards where student_id = p_student_id and status = 'active') then
      raise exception '% has no card yet. Give them a card before recharging.', v_student.full_name;
    end if;
    raise exception 'This is not %''s card. Tap the card of the student you are recharging.', v_student.full_name;
  end if;

  -- The card is this student's: the normal recharge does the rest.
  return public.recharge_student(v_student.student_code, p_amount);
end;
$$;

revoke execute on function public.recharge_student_by_card(uuid, text, integer) from public, anon;
grant execute on function public.recharge_student_by_card(uuid, text, integer) to authenticated;
