-- Undoes freeze-supabase.sql (rollback: the old system takes changes again).
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -1 -f unfreeze-supabase.sql
do $$
declare
  v_table text;
begin
  for v_table in select tablename from pg_tables where schemaname = 'public' loop
    execute format('drop trigger if exists hb_frozen on public.%I', v_table);
  end loop;
end $$;
drop function if exists public.hb_frozen();
