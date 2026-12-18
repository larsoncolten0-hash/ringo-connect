-- ============================================================================
-- READ-ONLY RECONCILIATION QUERIES. NOT RUN. Select statements only: they change nothing.
-- For the owner to run in the Supabase SQL editor (production is not queried by the assistant without approval). Each query returns COUNTS or ids only; no phone numbers, names or emails.
-- Table / column names marked (confirm) were taken from the code and should be checked against the live schema before running.
-- ============================================================================

-- 1. Music: unpaid orders that hold a Fapshi reference (the "legacy references": each needs a Fapshi status lookup before anything is done with it).
select id, created_at, updated_at, payment_status, left(pending_fapshi_trans_id, 6) || '...' as ref_prefix, now() - created_at as age
from public.music_orders
where pending_fapshi_trans_id is not null and coalesce(payment_status, '') <> 'paid'
order by created_at;

-- 2. Music: paid orders with no earnings row (should be zero for Mobile Money orders that were confirmed through the verified path).
select o.id, o.created_at, o.payment_method, (o.pending_fapshi_trans_id is not null) as has_fapshi_ref
from public.music_orders o
left join public.music_sale_earnings e on e.order_id = o.id
where o.payment_status = 'paid' and e.order_id is null
order by o.created_at;

-- 3. Music: paid orders with no delivery record (confirm the delivery table and its order column).
select o.id, o.created_at
from public.music_orders o
left join public.music_delivery_emails d on d.order_id = o.id   -- (confirm)
where o.payment_status = 'paid' and d.order_id is null
order by o.created_at;

-- 4. Plans / bundles / association: pending rows by kind. 'attempt-%' = a start whose provider reference was never stored (uncertain / not recorded).
select case when provider_transaction_id like 'attempt-%' then 'placeholder (reference never stored)'
            when provider_transaction_id like 'manual-%' then 'manual'
            else 'has provider reference' end as kind,
       count(*) as n, min(created_at) as oldest, max(created_at) as newest
from public.payment_transactions
where provider = 'fapshi' and status = 'pending'
group by 1;

-- 5. Plans: pending rows that have a provider reference and are older than one day (each needs a Fapshi status lookup; the new sweep does this automatically once scheduled).
select id, user_id, plan_name, billing_interval, amount, created_at
from public.payment_transactions
where provider = 'fapshi' and status = 'pending' and provider_transaction_id not like 'attempt-%' and provider_transaction_id not like 'manual-%'
  and created_at < now() - interval '1 day'
order by created_at;

-- 6. Plans: a transaction marked success while its user is not on the plan it paid for (the unchecked-grant defect fixed in applyPayment.ts could have caused this in the past).
select t.id, t.user_id, t.plan_name, t.created_at
from public.payment_transactions t
join public.users u on u.id = t.user_id
left join public.plans p on p.name = t.plan_name
where t.provider = 'fapshi' and t.status = 'success' and t.plan_name not like 'card_bundle:%' and p.id is not null and u.plan_id is distinct from p.id
order by t.created_at desc
limit 100;   -- a user may legitimately have moved to another plan since: read each row, do not bulk-fix

-- 7. Church giving: live gifts with no provider reference (uncertain starts) and live gifts past their window.
select status, provider_status, count(*) as n, min(created_at) as oldest
from public.church_gifts
where status in ('initiated', 'pending') and (provider_transaction_id is null or expires_at < now())
group by status, provider_status;

-- 8. Church giving: two live gifts for the same fund and payer number (blocks the proposed unique index; see 2027-xx_church_gifts_one_live_attempt.sql).
select fund_id, count(*) as live_gifts, min(created_at) as oldest
from public.church_gifts
where status in ('initiated', 'pending')
group by fund_id, payer_phone
having count(*) > 1;

-- 9. Church giving: succeeded gifts with no earnings row.
select g.id, g.created_at
from public.church_gifts g
left join public.church_gift_earnings e on e.gift_id = g.id   -- (confirm column)
where g.status = 'succeeded' and e.gift_id is null;

-- 10. Shop and Protection: the payment tables are named in src/lib/productCheckout/supabaseStore.ts and src/lib/protection/supabaseStore.ts (confirm). The same two questions apply:
--     (a) payments in status 'initiated' / 'pending' with provider_transaction_id null and provider_status = 'UNCERTAIN' (uncertain starts), and
--     (b) orders in 'awaiting_payment' that have a payment whose provider_transaction_id is set but which the sweep has not settled.
