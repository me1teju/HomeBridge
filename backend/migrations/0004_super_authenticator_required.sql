-- Super users must have their authenticator: a password alone gives no rights.
--
-- Off on Supabase while some phones had a Super app without the screen for it
-- (docs/decisions.md). Every Super app that can reach this server has it, and
-- moving from Supabase does not bring the authenticators along, so without this
-- every super user would be password-only after the move.
create or replace function public.super_mfa_required() returns boolean
language sql immutable set search_path = ''
as $$ select true $$;
