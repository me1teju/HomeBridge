-- CUTOVER NIGHT ONLY: stops every change to the old Supabase database, so that
-- nothing is written after the copy is made, and old apps can't keep using it.
-- Reading still works. Undo with unfreeze-supabase.sql.
--
-- Run by hand, with the owner's go-ahead (not a migration on purpose):
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -1 -f freeze-supabase.sql
-- New sign-ups in Supabase Auth are not covered (that table isn't ours), but
-- their profile can't be saved.

-- A call running now could never be charged correctly or hung up once frozen.
-- Nothing new can start while this lock is held (run with -1, as above).
lock table public.calls in exclusive mode;
do $$ begin
  if exists (select 1 from public.calls where status in ('ringing', 'connected')) then
    raise exception 'A call is running. Wait for it to end, then freeze again.';
  end if;
end $$;

create or replace function public.hb_frozen() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'Hello Bheta is moving to a new system. Please update the app or try again later.';
end;
$$;

do $$
declare
  v_table text;
begin
  for v_table in select tablename from pg_tables where schemaname = 'public' loop
    execute format('drop trigger if exists hb_frozen on public.%I', v_table);
    execute format(
      'create trigger hb_frozen before insert or update or delete on public.%I
         for each row execute function public.hb_frozen()', v_table);
  end loop;
end $$;
