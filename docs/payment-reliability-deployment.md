# Payment reliability: what was built, how to switch it on

This replaces the earlier "proposals" document for everything that is now implemented. Nothing here was run against production, and no real or sandbox payment was made while building it.

## The rule behind every change

An uncertain payment is never a failed payment. A payment is marked paid only after the server itself asked Fapshi, got `SUCCESSFUL` for the right transaction and the right amount. Only a clear refusal (Fapshi's own 400, 401, 403 or 422 answer) is treated as "nothing was started". Everything else (timeouts, lost connections, 5xx, 409, 429, 404, gateway pages, unreadable replies) keeps the attempt open and blocks a second prompt.

## What is implemented

| Area | Behaviour |
|---|---|
| Lost transaction id (Music, Shop, Protection, Church Giving) | An attempt that Fapshi may have accepted but whose answer never arrived is marked uncertain. A read-only Fapshi lookup (`GET /transaction/{userId}`) finds the transaction carrying that attempt's own reference. Exactly one match (same reference, same user, same amount, a collection) stores the id with a conditional write. The existing status check then verifies status and amount before anything is settled. No match, several matches or a failed lookup change nothing. |
| Subscription, Card Bundle, Association | One open attempt per user and plan is resumed, never repeated. The attempt is recorded (placeholder reference) before Fapshi is asked; simultaneous requests send one prompt. Every attempt now has a unique Fapshi reference (the route's reference plus the attempt's random id). The `reconcile-plan-payments` sweep recovers placeholder rows through the lookup, then verifies and applies. |
| Card Bundle double extension | The payment is claimed first; only the caller that wins the claim extends the plan. If the extension fails the claim is handed back so the next check retries. |
| Church Giving atomic live attempt | One partial unique index (`2027-01-21`). The application maps the unique violation to "payment already pending" and expires the donor's stale live rows before inserting. Inert until the index exists. |
| Attempt history | Append-only `payment_attempts` table (`2027-01-22`), written best effort and silently. Nothing reads it to decide anything. |
| Sweeps | `reconcile-plan-payments` and `reconcile-protection-payments` are new; the product, church, music-delivery and signup sweeps also recover lost ids now (Shop and Church sweeps include uncertain attempts; the music sweep attaches lost references first). Bounded batches, 5 second status timeouts, no retries inside a sweep. |
| Timeouts | Payout and balance calls to Fapshi are now bounded (30 s and 7 s). A payout that times out is reported as an uncertain outcome (no httpStatus), exactly like a lost connection was before. Payment-critical routes have an explicit `maxDuration`. |
| Admin reporting | The financial overview separates verified successes, genuine failures (a failure Fapshi reported for a real transaction), attempts awaiting verification (uncertain or placeholder rows) and plain in-progress attempts. Attempts refused at the start, and the loser of two simultaneous requests, are no longer counted as payment failures. |

Not changed: Fapshi credentials and configuration, the payment request itself, the status check, the webhook, the status route, prices, fees, commissions, earnings, payouts, customer journeys, PawaPay.

## Migrations: exact order

Run these in the Supabase SQL editor, in this order. Each is additive and safe to run twice. None deletes or rewrites a payment row.

1. **Check first (read only):** `supabase/support/payment_transactions_reliability.verify.sql`. Read the constraints in result 2: any CHECK on `status` must allow `pending`, `success` and `failed` (the application already writes all three). If `payment_transactions_provider_txn_uidx` is missing in result 3, optionally apply `supabase/migrations/2026-10-06d_payment_transactions_idempotency.sql` first (it stops without changing anything if duplicates exist). The reliability work does not depend on it.
2. **Church Giving one live attempt:** run `supabase/support/2027-01-21_church_gifts_one_live_attempt.verify.sql` (the duplicates row must say PASS, meaning 0), then `supabase/migrations/2027-01-21_church_gifts_one_live_attempt.sql`, then the verify script again (every row PASS). If duplicates exist the migration stops and changes nothing: resolve them by hand (keep the earliest, mark the other `expired` only after confirming it was never paid).
3. **Payment attempt history:** `supabase/migrations/2027-01-22_payment_attempts.sql`, then `supabase/support/2027-01-22_payment_attempts.verify.sql` (every row PASS).

Rollbacks (each removes only what it added): `supabase/support/2027-01-21_church_gifts_one_live_attempt.rollback.sql`, `supabase/support/2027-01-22_payment_attempts.rollback.sql`. The application works without either migration: without the index Church Giving falls back to its existing check-then-insert guard, and without the table the history is silently skipped.

Read-only reconciliation queries for the historical records are in `docs/payment-reliability-proposals/read_only_reconciliation.sql`. They return counts and ids only.

## Required settings (nothing new to invent)

* `CRON_SECRET`: already used by the other sweeps. Vercel sends it as `Authorization: Bearer <CRON_SECRET>`. An unset secret makes every sweep refuse all requests.
* Fapshi credentials stay in the admin settings as today. The lookup uses the same collection credentials as payment requests; no new key.
* Fapshi dashboard: no webhook change is needed. Fapshi does not retry webhooks, which is why the sweeps exist. If the service restricts server IPs, the lookup comes from the same host as payment requests, so the existing whitelist covers it.
* `vercel.json`: two daily crons were added (`/api/cron/reconcile-plan-payments` at 11:45 and `/api/cron/reconcile-protection-payments` at 12:00 UTC), next to the twelve already there. The Vercel plan limit on cron jobs depends on your plan: the project already had more than two, so it is not on the Hobby limit, but confirm in the Vercel dashboard (Settings, Cron Jobs) that all fourteen appear after the next deployment.

## What cannot be fully solved from the repository

* Fapshi's list endpoint documents neither pagination, retention nor a rate limit. A lookup that finds nothing is therefore never treated as proof that no payment exists: the attempt stays as it is and a person can check the Fapshi dashboard.
* Crashes between "claim won" and "plan extended" for a Card Bundle leave a successful payment without a grant; the claim hand-back covers every handled failure but not a process killed in that instant. Query 6 in `read_only_reconciliation.sql` lists successful plan payments whose user is not on the plan.
* The six historical Music references still each need one Fapshi status lookup by a person (see `read_only_reconciliation.sql` query 1). Nothing was queried.
* The sweeps run once a day. A customer who paid and left is confirmed within a day at most, sooner if they return or the webhook arrives.
