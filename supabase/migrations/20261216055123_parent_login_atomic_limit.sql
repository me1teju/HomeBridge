-- Parent login limits can't be beaten by sending many tries at the same moment
-- (security audit run 2, lead 7, 2026-12-16).
-- Before: parent-login checked the limits (throttle_ok, a plain count) at the start and wrote the
-- try down (throttle_note) only after the password check, a second or so later. 50 tries sent
-- together all saw "0 so far" and all got a password guess, past the 10-per-phone limit.
-- Now: throttle_take() locks the keys, checks every limit and writes the try down in one step,
-- before the password is checked. The try is written as failed; parent-login marks it OK
-- (throttle_mark_ok) when the login works. A request that is over a limit writes nothing.
-- throttle_ok / throttle_note stay as they are: zone-login, the logged-out checks and kiosk card
-- login still use them (not part of this fix).

create function public.throttle_take(p_keys text[], p_maxes integer[], p_failures_only boolean[],
                                     p_window interval)
returns bigint[]   -- the new login_attempts ids (one per key), or null when over a limit
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text;
  v_ids bigint[] := '{}';
  v_id  bigint;
begin
  if p_keys is null or cardinality(p_keys) = 0
     or cardinality(p_keys) <> cardinality(p_maxes)
     or cardinality(p_keys) <> cardinality(p_failures_only) then
    raise exception 'throttle_take: keys, maxes and failures_only must have the same length';
  end if;

  -- One lock per key, always taken in the same (sorted) order, so two requests can't deadlock.
  -- Held until this call's transaction ends: the next request for the same key waits and then
  -- counts this request's rows.
  for v_key in select distinct k from unnest(p_keys) k order by k loop
    perform pg_advisory_xact_lock(hashtextextended('throttle:' || v_key, 0));
  end loop;

  for i in 1 .. cardinality(p_keys) loop
    if (select count(*) from public.login_attempts
         where key = p_keys[i] and at > now() - p_window
           and (not p_failures_only[i] or not ok)) >= p_maxes[i] then
      return null;
    end if;
  end loop;

  for i in 1 .. cardinality(p_keys) loop
    insert into public.login_attempts (key, ok) values (p_keys[i], false) returning id into v_id;
    v_ids := v_ids || v_id;
  end loop;
  return v_ids;
end;
$$;

-- The login worked: these tries count as OK (they no longer count as failed guesses).
create function public.throttle_mark_ok(p_ids bigint[]) returns void
language sql security definer set search_path = '' as $$
  update public.login_attempts set ok = true where id = any(p_ids);
$$;

revoke execute on function public.throttle_take(text[], integer[], boolean[], interval) from public, anon, authenticated;
revoke execute on function public.throttle_mark_ok(bigint[]) from public, anon, authenticated;
grant execute on function public.throttle_take(text[], integer[], boolean[], interval) to service_role;
grant execute on function public.throttle_mark_ok(bigint[]) to service_role;
