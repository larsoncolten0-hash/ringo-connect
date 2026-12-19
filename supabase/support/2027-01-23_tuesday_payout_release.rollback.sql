-- Rollback for supabase/migrations/2027-01-23_tuesday_payout_release.sql. Manual, in one transaction.
--
-- 1. Stops the Tuesday schedule for NEW earnings: the three insert triggers and their function are dropped. New earnings then use the legacy hold-days logic again.
--    No existing trigger or safeguard (church_gift_earnings_guard_trg, commerce_sale_earnings_guard_trg, ...) is touched.
-- 2. Restores the ORIGINAL available_at of the rows the one-time transition moved, and only rows that are still exactly as the transition left them: same new date and still
--    unclaimed. A row that was claimed into a payout, or whose date changed since, is left alone. Earnings created after the transition are not in the backup table and are
--    never touched (they keep their Tuesday date). The commerce guard allows an available_at change; music has no update guard; church is not involved at all.
-- 3. The backup table and next_payout_tuesday() are KEPT for review. Drop them separately, afterwards, if wanted (commented below).
begin;

drop trigger if exists music_sale_earnings_zz_tuesday_available_at_trg on public.music_sale_earnings;
drop trigger if exists commerce_sale_earnings_zz_tuesday_available_at_trg on public.commerce_sale_earnings;
drop trigger if exists church_gift_earnings_zz_tuesday_available_at_trg on public.church_gift_earnings;
drop function if exists public.payout_set_tuesday_available_at();

update public.music_sale_earnings e
   set available_at = b.old_available_at
  from public.payout_tuesday_transition_backup b
 where b.lane = 'music' and b.earning_id = e.id
   and e.available_at = b.new_available_at and e.payout_id is null and e.status = 'pending';

update public.commerce_sale_earnings e
   set available_at = b.old_available_at
  from public.payout_tuesday_transition_backup b
 where b.lane = 'commerce' and b.earning_id = e.id
   and e.available_at = b.new_available_at and e.payout_id is null and e.status = 'recorded';

-- Optional, only after the restore has been checked:
-- drop table if exists public.payout_tuesday_transition_backup;
-- drop function if exists public.next_payout_tuesday(timestamptz);

commit;
