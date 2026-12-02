-- Every recharge needs the student's card (owner, 2026-12-02, branch feature/nfc-cards;
-- correction list items 2 and 3, rollout step).
--
-- The new Hello Bheta Campus and Super builds (1.1.0) recharge only through
-- recharge_student_by_card(). The owner confirmed every campus phone has them, so the apps may
-- no longer call the old recharge_student(code, amount) directly (that would recharge without
-- a card). Owner approved this permission change on 2026-12-02.
--
-- The function itself stays exactly as it is: recharge_student_by_card() (security definer,
-- owned by postgres) still uses it inside, so the amount check, the recharges row, the
-- 15-minute undo and the balance log don't change. Only who may call it from an app changes.
-- To undo: grant execute on function public.recharge_student(text, integer) to authenticated;

revoke execute on function public.recharge_student(text, integer) from public, anon, authenticated;
