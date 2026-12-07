-- Fix (2026-12-07, found in the phone test): saving the limits in the Super app failed with
-- "UPDATE requires a WHERE clause". Supabase refuses an UPDATE without WHERE when it comes from
-- an app (a safety guard); the SQL test didn't go through that route. The settings table has
-- exactly one row (id = true), so the update now names it. Nothing else changes.
create or replace function public.super_set_recharge_limits(p_notify_at integer, p_stop_at integer)
returns public.recharge_limits
language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.staff;
  v_old public.recharge_limits;
  v_new public.recharge_limits;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can change recharge limits';
  end if;
  select * into v_me from public.staff where id = auth.uid();
  if p_notify_at is null or p_stop_at is null or p_notify_at < 1 or p_stop_at < 1 then
    raise exception 'Enter both limits as whole numbers above 0';
  end if;
  if p_stop_at > 10000000 then
    raise exception 'The limit can be at most 1,00,00,000 tokens';
  end if;
  if p_notify_at >= p_stop_at then
    raise exception 'The alert limit must be lower than the stop limit';
  end if;

  select * into v_old from public.recharge_limits where id for update;
  update public.recharge_limits
     set notify_at = p_notify_at, stop_at = p_stop_at, updated_at = now(),
         updated_by = v_me.id, updated_by_name = v_me.full_name
   where id
  returning * into v_new;
  if v_old.notify_at <> p_notify_at or v_old.stop_at <> p_stop_at then
    insert into public.recharge_limit_changes (old_notify, old_stop, new_notify, new_stop, staff_id, staff_name)
    values (v_old.notify_at, v_old.stop_at, p_notify_at, p_stop_at, v_me.id, v_me.full_name);
  end if;
  return v_new;
end;
$$;
