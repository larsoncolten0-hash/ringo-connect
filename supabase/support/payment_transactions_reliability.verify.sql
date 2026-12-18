-- READ-ONLY verification of public.payment_transactions for the payment reliability work. Select statements only: nothing is changed, nothing is created. Safe on production, any time.
-- payment_transactions is NOT created by any migration in this repository, so its real columns, constraints, indexes and triggers can only be read from the live database.
-- Run each statement in the Supabase SQL editor and compare with the expectations in the comments. Results are structure and counts only (no customer data).

-- 1. Columns. Expected: user_id, provider, provider_transaction_id (text, nullable), plan_name, billing_interval, amount, currency, status, created_at, updated_at.
select column_name, data_type, is_nullable, column_default
from information_schema.columns where table_schema = 'public' and table_name = 'payment_transactions' order by ordinal_position;

-- 2. Constraints. Look for any CHECK on status (it must allow 'pending', 'success' and 'failed', which the application already writes) or on provider_transaction_id.
select conname, contype, pg_get_constraintdef(oid) as definition
from pg_constraint where conrelid = 'public.payment_transactions'::regclass order by conname;

-- 3. Indexes. If payment_transactions_provider_txn_uidx (unique on provider + provider_transaction_id where not null) is missing, supabase/migrations/2026-10-06d_payment_transactions_idempotency.sql has not been applied.
-- The reliability work does not require it (each placeholder is a unique random value) but it is the database's last guard against two rows for one provider transaction.
select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'payment_transactions' order by indexname;

-- 4. Triggers. Expected: the affiliate commission trigger, which acts only when status = 'success'.
select tgname, pg_get_triggerdef(oid) as definition from pg_trigger where tgrelid = 'public.payment_transactions'::regclass and not tgisinternal;

-- 5. Row level security: who can read the table. Reliability code uses the server (service role) only.
select relrowsecurity as rls_enabled from pg_class where oid = 'public.payment_transactions'::regclass;
select policyname, cmd, roles, qual from pg_policies where schemaname = 'public' and tablename = 'payment_transactions';

-- 6. How the table is used today: counts by status and by kind of reference.
select status,
       case when provider_transaction_id is null then 'no reference'
            when provider_transaction_id like 'attempt-%' then 'placeholder (reference never stored)'
            when provider_transaction_id like 'manual-%' then 'manual'
            else 'provider reference' end as kind,
       count(*) as n
from public.payment_transactions group by 1, 2 order by 1, 2;

-- 7. Duplicate provider references (must be none; the unique index in point 3 prevents them).
select provider, provider_transaction_id, count(*) as n
from public.payment_transactions where provider_transaction_id is not null group by 1, 2 having count(*) > 1;

-- 8. Plan payments marked successful whose user is not on that plan (see docs/payment-reliability-proposals/read_only_reconciliation.sql query 6): read each row, a user may have moved plan since.
