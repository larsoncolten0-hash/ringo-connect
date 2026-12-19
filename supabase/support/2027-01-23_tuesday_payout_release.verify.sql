-- Read-only checks for supabase/migrations/2027-01-23_tuesday_payout_release.sql. Run in the Supabase SQL editor. Changes nothing.

-- 1. The three insert triggers exist and are enabled (tgenabled = 'O'), and run after every existing insert trigger (name order).
select c.relname as table_name, t.tgname, t.tgenabled
  from pg_trigger t join pg_class c on c.oid = t.tgrelid
 where not t.tgisinternal and c.relname in ('music_sale_earnings', 'commerce_sale_earnings', 'church_gift_earnings')
   and (t.tgtype & 4) = 4                       -- INSERT triggers
 order by c.relname, t.tgname;

-- 2. The Church guard is intact and enabled (expect one row, tgenabled = 'O').
select tgname, tgenabled from pg_trigger where tgname = 'church_gift_earnings_guard_trg' and not tgisinternal;

-- 3. The four request functions still exist (their definitions are not part of this change).
select proname from pg_proc where pronamespace = 'public'::regnamespace
   and proname in ('request_music_payout', 'request_commerce_payout', 'request_church_payout', 'next_payout_tuesday', 'payout_set_tuesday_available_at') order by proname;

-- 4. Schedule boundaries (expect: 2026-12-21 23:00+00, 2026-12-28 23:00+00, 2026-12-21 23:00+00, 2027-01-04 23:00+00).
select p as at, public.next_payout_tuesday(p) as next_release from (values
  (timestamptz '2026-12-21 22:59:59+00'),   -- Monday 23:59:59 Douala  -> one second later
  (timestamptz '2026-12-21 23:00:00+00'),   -- Tuesday 00:00:00 Douala -> a full week later
  (timestamptz '2026-12-19 17:29:00+00'),   -- Saturday
  (timestamptz '2026-12-31 12:00:00+00')) v(p);

-- 5. The transition: rows recorded per lane, their original dates, and how many still carry the target date untouched.
select b.lane, count(*) as rows_moved,
       count(*) filter (where b.old_available_at > b.new_available_at) as accelerated,
       count(*) filter (where b.old_available_at < b.new_available_at) as delayed,
       min(b.moved_at) as moved_at
  from public.payout_tuesday_transition_backup b group by b.lane order by b.lane;

-- 6. Still-unclaimed Music / Shop earnings that are NOT on the target date and not in the backup (expect only ineligible rows, or rows created after the transition on a
--    Tuesday 00:00 Douala boundary). Church is listed separately: its pre-existing row keeps its old date by design.
select 'music' as lane, e.id, e.available_at, e.created_at from public.music_sale_earnings e
 where e.status = 'pending' and e.payout_id is null
   and not exists (select 1 from public.payout_tuesday_transition_backup b where b.lane = 'music' and b.earning_id = e.id)
   and not (e.available_at at time zone 'Africa/Douala')::time = time '00:00'
union all
select 'commerce', e.id, e.available_at, e.created_at from public.commerce_sale_earnings e
 where e.status = 'recorded' and e.payout_id is null
   and not exists (select 1 from public.payout_tuesday_transition_backup b where b.lane = 'commerce' and b.earning_id = e.id)
   and not (e.available_at at time zone 'Africa/Douala')::time = time '00:00'
union all
select 'church (pre-existing, expected)', e.id, e.available_at, e.created_at from public.church_gift_earnings e
 where e.status = 'recorded' and e.payout_id is null and not (e.available_at at time zone 'Africa/Douala')::time = time '00:00';

-- 7. Admin hold-days columns still exist and are labelled legacy.
select attname, col_description('public.platform_settings'::regclass, attnum) as comment
  from pg_attribute where attrelid = 'public.platform_settings'::regclass
   and attname in ('music_payout_hold_days', 'commerce_payout_hold_days', 'church_payout_hold_days');
