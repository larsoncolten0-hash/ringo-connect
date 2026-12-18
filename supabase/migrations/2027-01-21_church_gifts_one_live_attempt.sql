-- ============================================================================
-- Ringo Connect - Church Giving: make "one live gift attempt per payer number and fund" atomic.
--
-- THE PROBLEM
--   startGift (src/lib/church/giving/gifts/flow.ts) checks hasLiveGift() and then inserts. Two simultaneous requests can both pass the check and both send a payment prompt.
--
-- WHAT THIS ADDS (additive: nothing is changed, deleted or rewritten)
--   ONE partial unique index: at most one row per (fund_id, payer_phone) whose status is 'initiated' or 'pending'. A second simultaneous insert fails with a unique violation (23505)
--   and the application answers "payment already pending" instead of sending a second prompt. Gifts that have succeeded, failed, expired or been cancelled are not in the index, so
--   legitimate consecutive donations are untouched. The application marks the payer's stale live rows (window passed) 'expired' immediately before inserting, so a stale row cannot block a new gift.
--
-- RLS / SECURITY: no table, column, policy, grant or function is created or changed. church_gifts keeps its row level security exactly as it is.
--
-- SAFE TO RUN: if two live rows for the same fund and payer number already exist, the block STOPS with an error and changes nothing: resolve them by hand (keep the earliest; mark the other
-- 'expired' only after confirming it was never paid) and run this again. It does nothing (and says so) if the table or the index already exists.
-- The application change that goes with it is inert until this index exists.
-- ROLLBACK: supabase/support/2027-01-21_church_gifts_one_live_attempt.rollback.sql   VERIFY: supabase/support/2027-01-21_church_gifts_one_live_attempt.verify.sql
-- ============================================================================
do $$
declare
  v_dups bigint;
begin
  if to_regclass('public.church_gifts') is null then
    raise notice 'church_gifts not found in this database: nothing to do';
    return;
  end if;
  if exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'church_gifts_one_live_attempt_idx') then
    raise notice 'church_gifts_one_live_attempt_idx already exists: nothing to do';
    return;
  end if;
  select count(*) into v_dups from (
    select 1 from public.church_gifts where status in ('initiated', 'pending') group by fund_id, payer_phone having count(*) > 1
  ) d;
  if v_dups > 0 then
    raise exception 'church_gifts has % fund/payer-number groups with more than one live gift. Nothing was changed. Resolve them by hand (see the header), then run this again.', v_dups;
  end if;
  create unique index church_gifts_one_live_attempt_idx on public.church_gifts (fund_id, payer_phone) where status in ('initiated', 'pending');
end $$;
