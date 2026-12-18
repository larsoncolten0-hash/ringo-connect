-- ROLLBACK for supabase/migrations/2027-01-22_payment_attempts.sql. Removes ONLY the history table and its guard function. No payment, order or gift row is touched,
-- and no payment flow depends on this table (the application records to it best-effort and silently ignores a missing table).
drop table if exists public.payment_attempts;
drop function if exists public.payment_attempts_append_only();
