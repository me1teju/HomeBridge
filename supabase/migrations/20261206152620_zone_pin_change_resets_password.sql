-- Security audit run 1 (2026-12-06), finding "campus can set its own password" (owner: reset it
-- whenever the PIN changes).
-- A campus logs in with Campus ID + PIN, which gives it a normal Supabase login for the campus's
-- hidden account. With that login someone could set their OWN password on the hidden account and
-- later sign in with it, never typing the PIN. Changing the PIN (e.g. after a staff member leaves)
-- only logged the campus out, so that self-set password kept working.
-- Now changing the PIN also gives the hidden account a new random password that nobody knows
-- (same bcrypt format Supabase uses), in the same step. Old PIN holders are out: their sessions
-- are ended and any password they set no longer works. Blocking/removing a campus already cut
-- all rights (is_active / deleted_at).

create or replace function public.super_set_zone_pin(p_staff_id uuid, p_pin text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can change campus PINs';
  end if;
  perform public.get_zone_for_update(p_staff_id);
  perform public.check_zone_pin_format(p_pin);
  insert into public.zone_secrets (staff_id) values (p_staff_id) on conflict do nothing;
  update public.zone_secrets
     set pin_encrypted = extensions.pgp_sym_encrypt(p_pin, public.zone_pin_key()),
         pin_set_at = now(), failed_count = 0, locked_until = null
   where staff_id = p_staff_id;
  -- New: a fresh random password for the hidden login (nobody knows it; campuses use the PIN).
  update auth.users
     set encrypted_password = extensions.crypt(encode(extensions.gen_random_bytes(32), 'base64'),
                                               extensions.gen_salt('bf')),
         updated_at = now()
   where id = p_staff_id;
  perform public.end_zone_sessions(p_staff_id);
end;
$$;
-- (grants unchanged)
