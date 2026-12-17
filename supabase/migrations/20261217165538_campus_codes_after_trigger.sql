-- Fix for 20261217165011_campus_codes.sql (2026-12-17).
--
-- The code guard ran BEFORE the staff row was saved, so recording a new campus's code in
-- campus_codes failed (the campus row didn't exist yet) and every new campus was refused.
-- It now runs AFTER the row is saved. Its checks still stop the save: an error raised
-- here undoes the whole change. Nothing else changes.

drop trigger staff_campus_code_guard on public.staff;

create trigger staff_campus_code_guard
  after insert or update of login_id on public.staff
  for each row execute function public.staff_campus_code_guard();
