-- Security audit run 1 (2026-12-06), finding "staff read policy".
-- The "staff read" rule let anyone with is_admin() read every staff row. Since campuses became
-- operators, is_admin() is true for every campus login, so each campus could list every other
-- campus's Campus ID and name and the super users. Now: everyone sees their own row; only super
-- users (with their authenticator code when they have one) see all rows. The Campus app only ever
-- reads its own row (apps/admin/src/lib/auth.tsx); the staff picker is in the Super app.

drop policy "staff read" on public.staff;
create policy "staff read" on public.staff for select to authenticated
  using (id = auth.uid() or public.is_super_user());
