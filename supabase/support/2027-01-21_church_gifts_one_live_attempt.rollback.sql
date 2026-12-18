-- ROLLBACK for supabase/migrations/2027-01-21_church_gifts_one_live_attempt.sql. Removes ONLY the index; no gift row is touched.
-- The application keeps working without it (it falls back to the existing check-then-insert guard).
drop index if exists public.church_gifts_one_live_attempt_idx;
