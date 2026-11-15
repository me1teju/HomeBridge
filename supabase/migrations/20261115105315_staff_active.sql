-- =====================================================================
-- Make staff active / inactive (super users only), 2026-11-15
--  • An inactive person is locked out at once: every read rule and
--    server function checks "active staff".
--  • Their past recharges are kept.
--  • When deactivating an operator, their kiosks can be moved to another
--    active operator in the same step (or left with no operator).
--  • Safety: you can't deactivate yourself, and the last active super
--    user can't be deactivated (otherwise nobody could manage staff).
-- =====================================================================

create function public.set_staff_active(
  p_staff_id      uuid,
  p_active        boolean,
  p_move_kiosks_to uuid default null   -- only used when deactivating
)
returns integer   -- how many kiosks were moved
language plpgsql security definer set search_path = '' as $$
declare
  v_target public.staff;
  v_moved  integer := 0;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can change staff';
  end if;

  select * into v_target from public.staff where id = p_staff_id for update;
  if not found then
    raise exception 'Staff member not found';
  end if;

  if p_active then
    update public.staff set is_active = true where id = p_staff_id;
    return 0;
  end if;

  -- Deactivating
  if p_staff_id = auth.uid() then
    raise exception 'You can''t deactivate yourself';
  end if;
  if v_target.role = 'super_user' and not exists (
       select 1 from public.staff
       where role = 'super_user' and is_active and id <> p_staff_id) then
    raise exception 'This is the last active super user, so they can''t be deactivated';
  end if;

  if p_move_kiosks_to is not null then
    if p_move_kiosks_to = p_staff_id then
      raise exception 'Choose a different operator to take over the kiosks';
    end if;
    perform public.check_kiosk_operator(p_move_kiosks_to);
    update public.kiosks set operator_id = p_move_kiosks_to where operator_id = p_staff_id;
    get diagnostics v_moved = row_count;
  end if;

  update public.staff set is_active = false where id = p_staff_id;
  return v_moved;
end;
$$;

revoke execute on function public.set_staff_active(uuid, boolean, uuid) from public, anon;
grant execute on function public.set_staff_active(uuid, boolean, uuid) to authenticated;
