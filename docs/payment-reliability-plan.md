# Payment reliability: what is done, what is investigated, what is planned, what needs Fapshi approval

Status: Phase 1 and its review corrections are implemented on branch `feat/payment-reliability` (uncommitted). Everything under "Phase 2" is a PLAN only.
Standing rules: no change to `fapshi.ts`, any Fapshi adapter, the Fapshi webhook or status routes, credentials, provider configuration or verification logic without
separate written approval; no migration applied; no payment started (real or sandbox); no PawaPay change.

The principle behind every item: **an uncertain payment is never a failed payment.** A customer is told "failed" only when it is confirmed that nothing was sent (or
Fapshi's own final verdict is FAILED). Everything else is "we are checking", and no second request is sent while an earlier one might still complete.

**Payment reliability is NOT complete.** The list under "What is still open" is the honest state. Nothing here has been verified in production.

---------------------------------------------------------------------------------------------------------------------------------------

## What Fapshi's own public documentation says (read, not called)

Source: docs.fapshi.com (direct-pay, payment-status, transaction-handling, webhook, search-transactions, transaction-by-user, request-status). No API was called.

| Topic | Documented fact | Consequence for us |
|---|---|---|
| Statuses | CREATED, PENDING, SUCCESSFUL, FAILED, EXPIRED. SUCCESSFUL final. For direct pay: **"Direct payment transactions cannot and do not expire. Consequently, their final state is either SUCCESSFUL or FAILED."** EXPIRED applies to payment links only. | An open direct-pay attempt has no documented age after which it is dead, so we never invent one (D4). FAILED is final for direct pay. |
| Unknown id | payment-status: 400 malformed id, **404 "no transaction with that ID was issued ... for your service"**. Docs: *"Never treat a 400 or 404 response as a payment failure: it means the transaction does not exist."* The 404 message text is not documented. | A 400/404 means "no such transaction": no money moved under it, so the reference may be retired. Any other error says nothing (D4). |
| Duplicates | externalId is not unique; **no idempotency keys**; *"Sending the same request twice creates two transactions and sends two payment prompts."* | Uniqueness and "one attempt at a time" are OUR job (Phase 1). |
| Timeout guidance | *"If a transaction creation request times out ... do not blindly resend it. The transaction may already exist."* Recovery: **GET /transaction/{userId}** with the userId you sent, find the entry whose externalId matches; if found keep its transId, if not found it is safe to resend. | This is the sanctioned way to recover an orphan. Every lane already stamps `userId` (music: the order id). Needs a Fapshi-client change (below). |
| Webhooks | Sent on SUCCESSFUL, FAILED, EXPIRED. **"Webhooks are not retried automatically ... Fapshi sends only one webhook request per event."** Authenticated by a static shared secret header `x-wh-secret` (not an HMAC). Docs: confirm with GET /payment-status before fulfilling. | **A correction to my earlier plan:** answering a webhook with a non-2xx does NOT make Fapshi retry, so that item is dropped. A lost webhook is only ever recovered by status checks or the userId lookup. |
| Rate limit | payment-status: 6 requests/minute per transId (429). | Polling every 3 s exceeds it; the client already tolerates failed polls. The pre-check before a retry may meet a 429 and is then refused retryably. |
| Dates | dateInitiated/dateConfirmed format is documented inconsistently (date only vs full timestamp). | Nothing in this work depends on them. |

---------------------------------------------------------------------------------------------------------------------------------------

## Implemented (no Fapshi file touched)

### Phase 1 (first pass)
Music pay route as a thin wrapper over `src/lib/music/pay/start.ts` (tested rules) and `supabaseStore.ts` (checked writes); unique per-attempt externalId
`music-order-<id>-<suffix>` accepted by the binding; earlier attempt checked first; one attempt at a time through a conditional claim on `updated_at`; uncertain never
reported as failed; single-flight browser, safe reply parsing, "we're checking" state without "Try again", no silent fall-back; ambiguous-failure status check in the shop,
church-store and protection controllers; `musicOrderPayment.ts` stops all side effects if the paid-update fails; `maxDuration` on the six pay routes.

### Review corrections (this round)

| Id | Defect found by the independent review | Correction |
|---|---|---|
| D1 | The hold after a failed retry depended on whether a reference existed, so an uncertain retry over a dead reference was only held 20 s. | The claim now **retires the dead reference in the same conditional write**, so "claimed, no reference" is one state with one 120 s hold. A dead (final) attempt carries no hold of its own; a double click is absorbed by the claim, not a timer. A clear refusal gives back both the marker and the retired reference. |
| D2 | Fapshi SUCCESSFUL but refused by the verified path (another order's id / another amount) was treated as "retired" and a new prompt was sent. | Answered `payment_review` (409). Nothing new is sent; the reference is kept; the browser shows an explanation with no retry and no "pay again". |
| D3 | The route could outlive its limit: up to ~22 s of status retries + 20 s payment + the confirmation that may also deliver the MP3. | The pre-check is bounded (5 s, one quick retry, via the existing options of the existing function) and the music route has `maxDuration = 60`, the same as `pay-status`. |
| D6 | Church-gift start and protection pay routes had no explicit duration. | `maxDuration = 30` on `public/church-gifts` and `protection/transactions/[id]/pay`. |
| D7 | A save whose answer was lost made the retry see its own id and report "conflict" / "not recorded". | After a non-confirmed save the order is re-read; our own id in the slot counts as saved. A different id is never overwritten. |
| D11 | The test exemptions were whole-file and permanent. | Exemptions are **content-pinned**: a file is exempt only while byte-identical to the reviewed version (sha256). Any later edit to a pinned file re-trips the guards (shown by test). Only files a guard actually inspects are listed; the `musicShop` "not removed" rule compares occurrence counts. |
| D5 | Shop, church giving and protection recorded ANY provider error as a failed payment. | Only a **clear refusal** (the provider answered 400, 401, 403 or 422 with a message of its own; final-review finding D1: every other 4xx, and any such status carrying only the client's generic "failed (NNN)" text, is uncertain) fails the attempt. Anything else leaves it `initiated` (live), marked `UNCERTAIN`, answers "pending", keeps the order reservation, and refuses a second attempt for the whole window, so no second prompt can go out. It expires on its own (as expired, not failed). Shared rule in `src/lib/paymentErrors.ts` (the shop and protection modules keep a tested local copy because they import nothing from outside). |
| D5 (extra) | **Church giving had no "one live attempt" guard at all**: every tap created a new gift and a new prompt, limited only by the rate limiter. | New `hasLiveGift` check (same payer number and fund, initiated/pending, not expired), `payment_already_pending` (409), EN/FR text, evaluated before the limiter so a refused retry costs nothing. |

---------------------------------------------------------------------------------------------------------------------------------------

## Investigations

### D4: references that cannot be checked or never resolve (policy established, partly implemented)
Policy, from Fapshi's own documentation:
1. **Fapshi says the id does not exist (HTTP 400/404, not flagged uncertain) -> retire the reference and allow a new attempt.** Implemented (`isUnknownReference`). Retired id is logged.
2. **Any other status-check error (timeout, 5xx, 429, 403, unknown) -> refuse retryably; it says nothing about the transaction.** Implemented.
3. **Open (CREATED / PENDING) -> resume, whatever its age.** Direct-pay transactions do not expire, so there is no age at which an open one is dead. A cut-off would be an invention. Implemented as "resume".
4. **SUCCESSFUL but not this order's -> review, send nothing** (D2).
Not done, and why: the six legacy unpaid orders (2 to 94 days old) hold references whose status I have **not** looked up. Under this policy, 400/404 ones will be retired automatically on the customer's next attempt; open ones resume; the rest are refused retryably. A read-only status check of those six ids would show which applies and whether any customer actually paid. It needs your separate approval (it calls Fapshi).
Residual: an open legacy attempt that nobody will ever approve stays "resumed" for ever. The honest fix is an admin action that retires a reference after the lookup in 2.4 below confirms nothing is open, not an age rule.

### D8: a second prompt after "not recorded" (investigated, NOT implemented)
Facts: Fapshi does not deduplicate, so a prompt we never recorded can still be approved; the browser offers "Try again" after the ~2 minute poll window and the server cool-down also ends at 120 s.
Safe approaches, in order of preference:
- **A. Recover instead of waiting (needs Fapshi approval).** Before any new attempt on an order that ended `uncertain` / `not_recorded`, list the transactions Fapshi holds for that order (GET /transaction/{orderId}; the music lane stamps `userId` = order id) and adopt any open or successful one. This is Fapshi's documented recovery path and removes the double-charge window entirely. Needs a read-only wrapper in the Fapshi client.
- **B. A longer, outcome-specific hold without schema change.** For `not_recorded` only (rare), store the claim marker in the future (`updated_at = now + N minutes`), so the existing guard holds that order for N minutes. Works with today's columns; the cost is an order that cannot be retried for N minutes, and a future-dated `updated_at` that nothing else reads. Recommend N = 15.
- **C. A ledger.** The attempt ledger in the PawaPay branch's unapplied migration (provider, reference, lane, target, state; no deletes) would record `not_recorded` attempts and let the admin view and a sweep resolve them. Needs a migration (prepared there, not applied) and approval.
Recommendation: B now (small, reversible), A as soon as you approve a Fapshi-client change, C with the ledger.

### D12: earnings are at-most-once (investigated, NOT implemented)
Evidence (read-only counts): all 27 paid orders that carry a Fapshi reference have an earnings row; no earnings row sits against an unpaid order; the 8 paid mobile-money orders without earnings are 94 to 99 days old and have no reference (artist-marked, pre-Fapshi, correctly never earn). So **no case has occurred in production**; it is a latent risk.
Mechanism: `checkAndConfirmFapshiOrder` marks the order paid and then inserts the earnings row ignoring errors; later polls return early because the order is already paid, so a failed insert is never retried.
Safe approaches:
- **A. Idempotent repair step (no schema change).** A `ensureMusicEarnings(order)` that inserts the earnings row if absent (unique on `order_id`, so safe to repeat), called from the existing music delivery sweep for orders that are paid, mobile-money, have a stored reference and no earnings row. Detection is a read-only query; the insert reuses the same commission calculation. The order is only ever reached after verified payment, so this cannot create earnings for an unpaid order.
- **B. Surface it.** The "Unresolved payments" admin view (2.7) counts paid mobile-money orders with a reference and no earnings row, so a gap is visible in minutes.
- **C. Make the pair atomic** with a database function that marks paid and inserts the earnings in one transaction. Strongest; needs a migration.
Recommendation: A plus B (no migration). Not implemented in this round because it changes how money is recorded and should be reviewed on its own.

---------------------------------------------------------------------------------------------------------------------------------------

## What is still open (so "payment reliability" cannot be called complete)

1. **Orphaned payments** (Fapshi accepted, our function died before the id was stored) remain unrecoverable in every lane until the userId lookup exists (Fapshi change).
2. **Church giving: a simultaneous double request can still send two prompts.** The new guard is a check-then-insert; the database has no unique index on live gifts, so two requests in the same millisecond can both pass. The Give button is disabled while busy and every later retry is refused. A partial unique index needs a migration and an expiry sweep (an expired row would otherwise block the next gift).
3. **Uncertain shop / church / protection attempts are not recoverable** if the customer did approve: the attempt expires (as expired) and nothing finds the transaction (needs 1).
4. The six legacy music references are unchecked (D4).
5. Retired references live only in the server log (needs the ledger).
6. Order-creation replies can still be lost, which can create a duplicate order (not a duplicate payment).
7. Subscription, card-bundle and association routes still reuse one externalId, ignore the result of the `payment_transactions` insert and show raw error text (Fapshi-argument change).
8. Remaining routes without an explicit duration: the status routes (`products/orders/[id]/pay-status`, `protection/.../pay-status`, `public/church-gifts/[id]`, `billing/fapshi/status/[transId]`), the scanner and ticket pass (they confirm and may deliver), and the admin payout send/check routes.
9. Production behaviour is unverified: the real host limit and Fluid Compute setting are not in the repo; nothing has been run against Fapshi.

## Phase 2 plan (not implemented)

Legend: **[F]** needs a change to a Fapshi file / Fapshi call / webhook / configuration (approval required). **[M]** needs a migration (prepared, never applied). **[ ]** neither.

- **2.1 Uncertain handling** in shop, church giving, protection: **done** (above).
- **2.2 Subscription, card bundle, association [F for the externalId argument]:** unique externalId per attempt; check the `payment_transactions` insert and retry once; before calling Fapshi look for a `pending` row for the same user/plan/interval in the last 15 minutes and resume it (same rule as signup, no schema change); read the `uncertain` flag; stop returning `err.message`; UpgradeModal / AssociationPaymentModal parse safely and show EN/FR text by code.
- **2.3 Reconciliation [ ]:** one shared rule (an authenticated status check that matches the attempt's own reference, amount and currency; applied once); an admin "re-check now" per lane so the daily cron is not the only recovery.
- **2.4 Recovery of payments with no stored id [F]:** a read-only `GET /transaction/{userId}` wrapper in the Fapshi client (the documented recovery path), used (a) before a new attempt on an order that ended uncertain / not recorded, and (b) by the sweeps to adopt orphans; and webhook matching of music / shop / church gift / protection payments by `externalId` / `userId` (as the signup lane already does) so a payment approved late is applied without the customer polling. Webhook `x-wh-secret` should be verified if it is configured.
- **2.5 Delayed webhooks:** **corrected.** Fapshi never retries a webhook, so a non-2xx answer achieves nothing; recovery is by status polling and the lookup in 2.4.
- **2.6 Ledger [M]:** split the generic attempt ledger out of the PawaPay branch's migration for music and subscription attempts (history, atomic "one open attempt per target", admin visibility).
- **2.7 Admin visibility and alerts [ ]:** a read-only "Unresolved payments" page (music orders with a reference older than an hour, `not_recorded` / `uncertain` log lines, signups unpaid with a reference, shop / church / protection attempts initiated or pending past their window, attempts in review, paid mobile-money orders with no earnings row) and a Watchdog rule (existing `watchdog_events`, bell only) with a dedupe key per payment.

## Everything that still requires Fapshi authorization (none implemented)

1. **`src/lib/fapshi.ts`:** a read-only wrapper for GET /transaction/{userId}; and keeping status checks of historical payments working when `fapshi_enabled` is off for new payments (today `resolveCredentials()` throws).
2. **The webhook** (`billing/fapshi/webhook/route.ts`): match the other lanes by `externalId` / `userId`; verify `x-wh-secret` if set. (Not: "return non-2xx": Fapshi does not retry.)
3. **The `externalId` argument** of the subscription, association and card-bundle `fapshiDirectPay` calls.
4. **`billing/fapshi/status/[transId]`** (a verification route): `maxDuration` and safe error text.
5. **Fapshi dashboard / configuration:** confirm the live webhook URL and whether a webhook secret is set (not verifiable from the repo).
6. **Read-only status lookups of the six legacy references** (calls Fapshi).

## Database and deployment requirements

- This work needs **no migration** and no environment variable. Code only.
- Deploying changes the music `externalId` format; in-flight transactions keep the old form, which the binding still accepts. Orders that already hold a reference are checked before any new prompt.
- Church giving now refuses a second gift to the same fund from a number that has a live gift (up to the 15 minute window): expected, and the donor sees an explanation.
- Confirm in Vercel: the project's Function Max Duration and Fluid Compute setting, and the function region against the Supabase region.
- The PawaPay branch edits the same scope-guard lines in some tests; both branches should merge without conflict because this one leaves them alone.

---

## Hardening round 3: status by phase (uncommitted, feat/payment-reliability)

Proposals that need approval (Fapshi lookup, church migration, attempt history, externalId, cron schedule, historical lookups, deployment order) are in `payment-reliability-proposals.md` and `payment-reliability-proposals/`. Nothing there is applied.

| Phase | State | What exists |
|---|---|---|
| 1. Recover uncertain payments | **Partly done, rest needs approval** | New sweep for plan / bundle / association payments (`reconcile-plan-payments`, built, NOT scheduled): asks Fapshi for pending rows that have a stored id, applies only on SUCCESSFUL and an equal amount, through the existing idempotent path. Shop, church, music and signup already have sweeps. **Still open:** a payment whose id was never stored (needs the Fapshi lookup, proposal 1). |
| 2. Church giving concurrency | **Proposal only** | Unique partial index + application change (proposal 2, `2027-xx_church_gifts_one_live_attempt.sql`). The current check-then-insert is unchanged. |
| 3. Subscription, bundle, association | **Done except the reference** | `src/lib/billing/fapshiPlanPayment.ts` (+ store): one open attempt resumed, never repeated; the attempt recorded before Fapshi is called; simultaneous requests send one prompt (insert-then-arbitrate); uncertain is never failed; the id write is checked, retried and re-read; no provider text reaches the browser (browser maps a code to English / French text). The Fapshi call and its arguments, including the externalId, are unchanged. `applyPayment.ts`: a plan grant that fails is no longer recorded as a successful payment. **Held:** unique externalId per attempt (proposal 4). |
| 4. API durations | **Done** | maxDuration added to 12 more routes: status routes (shop, protection, church gift, admin charge-status) 30 s; payout checks 30 s; payout sends, admin approve, scanner scan 60 s. NOT touched: the Fapshi webhook and billing status route (Fapshi), and routes that are not payment-critical. `fapshiPayout` and `fapshiGetBalance` have **no timeout of their own** (a Fapshi change). |
| 5. Monitoring and reconciliation | **Proposal only** | Append-only `payment_attempts` table and an admin re-verify-only report (proposal 3). The plan sweep returns counts including stale placeholders, which makes uncertain plan payments visible now. |
| 6. Historical safety | **Plan and read-only SQL only** | `read_only_reconciliation.sql` and proposal 5. Nothing was queried or changed. |

Production is unverified.
