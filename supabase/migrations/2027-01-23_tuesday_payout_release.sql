-- ============================================================================
-- Ringo Connect - Weekly Tuesday payout release (Music, Shop, Protection, Church)
--
-- FILE NAME: "2027-01-23" is this file's POSITION in the repository's migration sequence (it follows 2027-01-22_payment_attempts.sql; the sequence dates run ahead of the calendar), NOT the
-- transition date. It must sort after 2027-01-12_church_gifts.sql, whose church_gift_earnings and church_payout_hold_days it depends on, so it cannot be dated earlier. The instant the
-- transition moves earnings to (22 December 2026 00:00 Africa/Douala) is the v_target constant in section 5. Migrations here are applied BY HAND in the Supabase SQL editor (there is no
-- supabase/config.toml, so no CLI ordering), in file-name order, and this file has no dependency on 2027-01-21 / 2027-01-22.
--
-- REQUIRES OWNER APPROVAL AND MANUAL APPLICATION. Additive: one helper function, one trigger function, three BEFORE INSERT triggers, one small rollback table, column comments
-- and a ONE-TIME transition of existing earnings. Roll back with supabase/support/2027-01-23_tuesday_payout_release.rollback.sql and check it with
-- supabase/support/2027-01-23_tuesday_payout_release.verify.sql (read-only).
--
-- POLICY
--   Earnings made from Tuesday 00:00 to Monday 23:59 (Africa/Douala) become withdrawable the FOLLOWING Tuesday at 00:00. Tuesday does not pay anyone: the seller still
--   requests the withdrawal themselves, through the existing request_music_payout() / request_commerce_payout() / request_church_payout(), which are NOT touched and still
--   enforce the admin-configured minimum, the row locks and the payout-method check. "Available" remains exactly: status unclaimed, payout_id null, available_at <= now().
--   Africa/Douala is UTC+1 all year (no daylight saving), so Tuesday 00:00 Douala is Monday 23:00 UTC.
--
-- HOW
--   1. next_payout_tuesday(ts) returns the next Tuesday 00:00 Douala STRICTLY after ts (an instant exactly at Tuesday 00:00 belongs to the new week and gets +7 days).
--   2. A BEFORE INSERT trigger on each covered ledger sets available_at from now() - the database clock, never new.created_at or a caller-supplied value, so a backdated or
--      explicit available_at cannot bypass the schedule. The trigger names start with "zz_" because Postgres fires same-event row triggers in name order: this one runs LAST,
--      after the legacy hold-days triggers (commerce_sale_earnings_set_available_at_trg, church_gift_earnings_guard_trg) and after the music app's explicit available_at, and
--      overwrites them unconditionally. The legacy admin hold-days settings therefore add NO extra waiting days for these lanes. They are kept in the database, labelled legacy.
--   3. Affiliate commissions and Ambassador payouts are not touched at all.
--
-- ONE-TIME TRANSITION (approved): every ELIGIBLE, unpaid and unclaimed Music and Shop/Protection earning, test accounts included, is moved to Tuesday 22 December 2026
-- 00:00 Africa/Douala. Eligible means the source records are still valid right now:
--   Music       status 'pending', payout_id null, order paid and not cancelled / refunded
--   Shop        status 'recorded', payout_id null, payment 'succeeded' and order 'paid' or 'fulfilled'
--   Protection  status 'recorded', payout_id null, transaction 'released' and no open dispute
-- Anything refunded, cancelled, disputed, reversed, requested or paid keeps its original date. The original date of every moved row is saved in
-- payout_tuesday_transition_backup so the move can be undone. The transition runs ONCE: it is skipped when the backup table already holds rows (so re-running this file never
-- touches an earning created since) and it is a no-op once the target instant has passed.
--
-- DOCUMENTED ONE-TIME EXCEPTION - CHURCH
--   The existing Church earnings ARE under the policy from now on (new ones get the next Tuesday through the trigger above), but a row that ALREADY exists is NOT moved.
--   church_gift_earnings_guard() rejects any change to available_at, and that safeguard is deliberately left exactly as it is: no disable, no bypass, no amendment.
--   At the time of writing there is one such row (475 XAF, already available, far below the 5000 XAF Church minimum). It is simply included in the matured total with every
--   later Church earning, and request_church_payout() still applies the live church_min_payout_xaf to that total, so it cannot be withdrawn before the total reaches the minimum.
--   OWNER DECISION "A1" (recorded): the Church guard is left completely unchanged (not disabled, bypassed or amended) and this row keeps its existing available_at. It is the ONE
--   exception to the one-time timestamp transition. Church earnings only mature on a Tuesday, so the matured Church total cannot change before 22 December 2026 and the row cannot be
--   withdrawn before then. OPERATIONAL RULE: do NOT lower church_min_payout_xaf to 475 or below before the 22 December 2026 transition has passed; that (and only that) would let this
--   row be withdrawn early. From then on it follows the Tuesday policy together with every later Church earning.
--
-- USD: unchanged. request_music_payout() applies no minimum to a non-XAF currency and this migration does not change that (see the report: a separate, open issue).
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. The schedule: next Tuesday 00:00 Africa/Douala strictly after p_at.
--    isodow: Mon=1 ... Tue=2 ... Sun=7. ((2 - isodow + 6) % 7) + 1 is 7 on a Tuesday, 1 on a Monday, 2 on a Sunday, 6 on a Wednesday.
-- ----------------------------------------------------------------------------
create or replace function public.next_payout_tuesday(p_at timestamptz default now())
returns timestamptz
language sql
stable
set search_path = pg_catalog, public
as $$
  select (((p_at at time zone 'Africa/Douala')::date
           + (((2 - extract(isodow from (p_at at time zone 'Africa/Douala'))::int + 6) % 7) + 1))::timestamp)
         at time zone 'Africa/Douala'
$$;
comment on function public.next_payout_tuesday(timestamptz) is 'managed by 2027-01-23_tuesday_payout_release.sql';

-- ----------------------------------------------------------------------------
-- 2. The trigger: available_at always comes from the database clock.
-- ----------------------------------------------------------------------------
create or replace function public.payout_set_tuesday_available_at()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  new.available_at := public.next_payout_tuesday(now());
  return new;
end;
$$;
comment on function public.payout_set_tuesday_available_at() is 'managed by 2027-01-23_tuesday_payout_release.sql';

drop trigger if exists music_sale_earnings_zz_tuesday_available_at_trg on public.music_sale_earnings;
create trigger music_sale_earnings_zz_tuesday_available_at_trg before insert on public.music_sale_earnings
  for each row execute function public.payout_set_tuesday_available_at();

drop trigger if exists commerce_sale_earnings_zz_tuesday_available_at_trg on public.commerce_sale_earnings;
create trigger commerce_sale_earnings_zz_tuesday_available_at_trg before insert on public.commerce_sale_earnings
  for each row execute function public.payout_set_tuesday_available_at();

drop trigger if exists church_gift_earnings_zz_tuesday_available_at_trg on public.church_gift_earnings;
create trigger church_gift_earnings_zz_tuesday_available_at_trg before insert on public.church_gift_earnings
  for each row execute function public.payout_set_tuesday_available_at();

-- ----------------------------------------------------------------------------
-- 3. Legacy labels. The admin hold-days settings stay (nothing is dropped or changed) but no longer drive availability for these lanes.
-- ----------------------------------------------------------------------------
comment on column public.platform_settings.music_payout_hold_days is 'LEGACY / INACTIVE since 2027-01-23: Music earnings are released on the next Tuesday 00:00 Africa/Douala (next_payout_tuesday). This value no longer adds waiting days.';
comment on column public.platform_settings.commerce_payout_hold_days is 'LEGACY / INACTIVE since 2027-01-23: Shop and Protection earnings are released on the next Tuesday 00:00 Africa/Douala (next_payout_tuesday). This value no longer adds waiting days.';
comment on column public.platform_settings.church_payout_hold_days is 'LEGACY / INACTIVE since 2027-01-23: Church earnings are released on the next Tuesday 00:00 Africa/Douala (next_payout_tuesday). This value no longer adds waiting days.';

-- ----------------------------------------------------------------------------
-- 4. Rollback record for the one-time transition. No policies: only the table owner and the service role can read or write it.
-- ----------------------------------------------------------------------------
create table if not exists public.payout_tuesday_transition_backup (
  lane text not null check (lane in ('music', 'commerce')),
  earning_id uuid not null,
  old_available_at timestamptz,
  new_available_at timestamptz not null,
  moved_at timestamptz not null default now(),
  primary key (lane, earning_id)
);
alter table public.payout_tuesday_transition_backup enable row level security;

-- ----------------------------------------------------------------------------
-- 5. The one-time transition. The triggers above are created first in this same transaction: CREATE TRIGGER takes a lock that waits for in-flight writers and blocks new
--    ones until commit, so no row can slip in on the old schedule. Church is deliberately absent (see the header).
-- ----------------------------------------------------------------------------
do $$
declare
  v_target constant timestamptz := timestamptz '2026-12-22 00:00:00+01';
  n_music int := 0;
  n_commerce int := 0;
begin
  if now() >= v_target then
    raise notice 'tuesday transition skipped: the target instant has already passed';
    return;
  end if;
  -- ONE-TIME: once it has run the backup table holds rows, and a re-run of this file must never move an earning created since (nor re-record anything).
  if exists (select 1 from public.payout_tuesday_transition_backup) then
    raise notice 'tuesday transition skipped: it has already been run (the backup table holds rows)';
    return;
  end if;

  with c as (
    select e.id, e.available_at as old_at
      from public.music_sale_earnings e
      join public.music_orders o on o.id = e.order_id
     where e.status = 'pending' and e.payout_id is null
       and o.payment_status = 'paid' and o.status not in ('cancelled', 'refunded')
       for update of e for share of o),
  b as (
    insert into public.payout_tuesday_transition_backup (lane, earning_id, old_available_at, new_available_at)
    select 'music', id, old_at, v_target from c
    on conflict (lane, earning_id) do nothing)
  update public.music_sale_earnings e set available_at = v_target from c where e.id = c.id;
  get diagnostics n_music = row_count;

  with c as (
    select e.id, e.available_at as old_at
      from public.commerce_sale_earnings e
     where e.status = 'recorded' and e.payout_id is null
       and ( (e.protection_transaction_id is null
              and exists (select 1 from public.customer_payments cp where cp.id = e.payment_id and cp.status = 'succeeded')
              and exists (select 1 from public.product_orders po where po.id = e.order_id and po.status in ('paid', 'fulfilled')))
          or (e.protection_transaction_id is not null
              and exists (select 1 from public.protection_transactions pt where pt.id = e.protection_transaction_id and pt.status = 'released')
              and not exists (select 1 from public.protection_disputes d where d.protection_transaction_id = e.protection_transaction_id and d.status = 'open')) )
       for update of e),
  b as (
    insert into public.payout_tuesday_transition_backup (lane, earning_id, old_available_at, new_available_at)
    select 'commerce', id, old_at, v_target from c
    on conflict (lane, earning_id) do nothing)
  update public.commerce_sale_earnings e set available_at = v_target from c where e.id = c.id;
  get diagnostics n_commerce = row_count;

  raise notice 'tuesday transition: % music and % shop/protection earnings moved to %; existing church earnings untouched by design', n_music, n_commerce, v_target;
end;
$$;

commit;
