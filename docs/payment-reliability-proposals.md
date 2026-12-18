# Payment reliability: proposals that need approval

> **SUPERSEDED.** The Fapshi lookup, the church index, the attempt history, the unique plan reference and the cron schedules in this document were approved and implemented. The current state and the deployment steps are in `payment-reliability-deployment.md`. Kept for the reasoning only.

Everything here is a PROPOSAL. Nothing in this file is implemented, applied or scheduled. The current implementation status is in `payment-reliability-plan.md`.
Facts about Fapshi come from its public documentation (https://docs.fapshi.com, read only, no API was called). Where the documentation is silent this file says so.

---

## 1. Fapshi read-only transaction lookup (needs approval: it changes `src/lib/fapshi.ts`)

**Why.** Four situations leave a payment that may exist at Fapshi with no transaction id on our side: the process dies after Fapshi accepted the request, the id could not be stored, the answer was lost (uncertain), or the customer approves late. Today those attempts expire unsettled (shop, protection, church giving) or stay held (music, plans). Fapshi documents exactly this recovery: *"Returns an array of transaction objects related to the specified user"*, meant for *"reconciliation after a lost creation response; match on the `externalId` you sent"*.

**Endpoint (documented).** `GET {base}/transaction/:userId`, `userId` matching `^[a-zA-Z0-9\-_]{1,100}$`. Base `https://live.fapshi.com` or `https://sandbox.fapshi.com`.

**Authentication.** The same `apiuser` / `apikey` headers every other call already uses, from the same `resolveCredentials()` (collection credentials, never the payout ones). GET, no body.

**Response (documented).** HTTP 200 with an ARRAY of transactions: `transId, status (CREATED|PENDING|SUCCESSFUL|FAILED|EXPIRED), medium, serviceName, transType (Collection|Payout), amount (integer), revenue, payerName, email, redirectUrl, externalId, userId, webhook, reason, financialTransId, dateInitiated, dateConfirmed`. A transaction appears *"as soon as it is created (status CREATED), with no delay"*. **Not documented:** pagination, a limit, date filters, a rate limit, error codes (only "4XX"), how long history is kept, and any `currency` field (Fapshi is XAF only for us).

**The change (one new exported function, nothing existing touched).**
`fapshiListTransactionsByUser(userId, opts?)`: a read-only wrapper over the existing private `fapshiRequest` (GET, 7 s timeout, the same retry-on-429/5xx used by `fapshiGetStatus`), returning `FapshiTransaction[]`. No existing export, request, header, retry or error behaviour changes. The existing payment-initiation and status code stays byte-for-byte as is.

**How ownership is established.** A transaction found this way is ours for an attempt only if ALL of these hold; otherwise it is ignored:
1. `userId` equals the id we stamped (music: the order id; shop: the order id; protection: the transaction id; church: the gift id; plans: the user id; signup: the request id);
2. `externalId` equals the reference stored on OUR row (`pp-<payment id>`, `pt-<payment id>`, `cg-<gift id>`, signup `signup-<id>-<attempt>`) or, for music, passes `isMusicOrderExternalId(order.id, externalId)` (the legacy un-suffixed form is accepted);
3. `transType` is `Collection`;
4. `amount` equals the amount recorded on our row when the attempt started (an exact integer comparison; there is no currency to compare, and every lane that uses this is XAF only, which the lane already enforces before starting);
5. `dateInitiated` is not before the attempt row's `created_at` (minus a small clock allowance), so an older payment is never attributed to a newer attempt.

**What it does with a match.** It never marks anything paid. It stores the found `transId` into the row that lacks one (conditional write: only where the id is still empty), then the EXISTING verified confirmation path asks Fapshi for the status of that `transId` and settles through the existing idempotent function (`checkAndConfirmFapshiOrder`, `checkProductPayment`, `checkProtectionPayment`, `refreshGift`, `applySuccessfulPayment`). A found `FAILED` is recorded as failed; `CREATED` / `PENDING` keep the attempt open.
**What it does with no match.** Nothing. An empty answer is NEVER proof that no payment exists (see credentials below), so the attempt stays held as uncertain until its window ends.

**Where it would be used (each is bounded):**
- before starting a new attempt on an order / gift / payment whose last attempt ended uncertain or not recorded (one lookup, never a second prompt before it answers);
- in the existing sweeps (`reconcile-product-payments`, `reconcile-church-gifts`, `music-delivery-retry`, the new `reconcile-plan-payments`) for rows that have no stored id, newest first, a small batch per run;
- an admin-only "check with the provider" action (read-only, see section 4).

**Old transactions.** Fapshi does not document retention. The lookup returns everything for a `userId`; for the plan lanes `userId` is the customer, so the array grows with every payment they ever made. Filter client-side by `externalId` and `dateInitiated`, look only at the newest ~50 entries, and treat a truncated or oversized reply as "no result" (never as absence).

**Credential and sandbox / live changes.** Fapshi documents separate credentials and base URLs per environment but does NOT say whether one environment's credentials can see the other's transactions (very likely not). Consequences, all handled by "absence proves nothing":
- a lookup runs with the CURRENT mode's credentials; an attempt made under a different mode will simply not be found;
- a status lookup of an old `transId` under other credentials returns 404 ("no transaction with that id was issued"), which today retires a music reference. **Before any credential or mode switch, the owner should confirm there are no open music references** (query 1 in `read_only_reconciliation.sql`), and the attempt history (section 3) records `provider_mode` per attempt so a later 404 can be explained;
- the lookup must use the same credential resolution as the original call, never a hard-coded mode.

**Rate limits.** Undocumented for this endpoint; the documented per-transaction status limit is 6 requests per minute. Run at most one lookup per row per sweep, no retry loop, and stop the sweep on the first 429.

**Risk.** Low and contained: read-only, additive, behind the existing credentials. The risk to manage is a false match, which the five ownership rules plus the second, ordinary status check remove.

---

## 2. Church Giving: atomic "one live gift per payer number and fund" (needs a migration the owner applies)

**Defect.** `startGift` reads (`hasLiveGift`) and then inserts. Two simultaneous requests can both pass and send two prompts.

**Solution.** One partial unique index, `church_gifts_one_live_attempt_idx on (fund_id, payer_phone) where status in ('initiated','pending')` (file: `2027-xx_church_gifts_one_live_attempt.sql`). The database then refuses the second insert with `23505`. It is non-destructive: it adds one index, changes no row, column, policy or grant, stops with a clear message instead of failing half way if a duplicate live pair already exists, and rolls back with one `drop index`. Row level security is untouched.

**Application change that goes with it (written here, not applied; harmless before the index exists):**
```ts
// store.ts insertGift: map the unique violation
if (error.code === "23505" && /church_gifts_one_live_attempt_idx/.test(error.message || "")) return { ok: false as const, reason: "live_attempt" as const };
// store.ts: expire this donor's stale live rows just before inserting (same transition refreshGift already makes)
async expireStaleLive({ fundId, phone, nowIso }) { await admin.from("church_gifts").update({ status: "expired" }).eq("fund_id", fundId).eq("payer_phone", phone).in("status", ["initiated","pending"]).lte("expires_at", nowIso); }
// flow.ts startGift, before insertGift:
await deps.store.expireStaleLive({ fundId: fund.id, phone: input.phone, nowIso });
// ...and after it:
if (!inserted.ok && inserted.reason === "live_attempt") return fail("payment_already_pending");
```
**Preserved:** consecutive donations (a gift that succeeded, failed, expired or was cancelled is not in the index), the 15 minute window, the donor experience and text (`payment_already_pending` already exists in English and French), settlement and receipts (an `expired` gift can still settle if Fapshi later says SUCCESSFUL: flow.ts keeps asking inside the late lookback). **No giving rule changes.**
**Test plan:** the in-memory church world gains a unique-violation hook; simultaneous `startGift` calls must produce one provider call and one gift row; a donor with a stale live row can give again; a second fund / second number are independent.

---

## 3. Platform-wide monitoring and an append-only attempt history

**Principle.** Reuse what exists (the rows and statuses already written, the reconcile sweeps, the admin financial overview). Add exactly one thing the current records cannot represent: a permanent, never-overwritten history of attempts (retired music references live only in server logs; plan placeholders are overwritten when the id arrives).

**Table (migration proposal, `2027-xx_payment_attempts.sql`).** `payment_attempts`: one insert-only row per event (`started, resumed, rejected, uncertain, not_recorded, reference_retired, confirmed, failed, recovered, needs_review`), with lane, subject id, our `external_id`, the provider reference when known, amount, currency, `provider_mode`, HTTP status. A trigger refuses UPDATE and DELETE; row level security is on with no policy (the server's service role only), so no business user, customer or browser can read it. It stores no phone numbers, names, emails or provider text. Nothing reads it to decide a payment, so it can be added or dropped without changing any flow.

**Admin report (read-only, admin-only, built on the existing admin shell; no new payment system).** One page of counts and rows to open, fed by the existing tables plus the history:

| Finding | Source |
|---|---|
| Payments stuck uncertain | plan placeholder rows (`attempt-%`) older than 15 min; shop / protection payments `UNCERTAIN`; church gifts `UNCERTAIN`; music orders claimed with no reference; history events `uncertain` / `not_recorded` |
| Attempts with no recorded reference | the same rows |
| Provider-confirmed, not reflected | history `confirmed` without the lane's paid state; plan rows pending whose status lookup says SUCCESSFUL (the sweep's `applied` / `amountMismatch` counters) |
| Paid, missing earnings / delivery | queries 2, 3, 9 of `read_only_reconciliation.sql` |
| Failed recovery | sweep counters `unchecked`, `amountMismatch`, history `needs_review` |

**Admin actions: re-verify only.** The one action is "check with the provider", which calls the EXISTING verified confirmation for that row. There is deliberately NO "mark as paid" action: a payment can only become paid through provider evidence, exactly as today.
**Not built yet:** the history writes in each lane and the admin page need the migration applied first, and the history events for the lookup need section 1.

---

## 4. Plans, bundles and association: a unique reference per attempt (needs approval: it changes the `externalId` argument of the Fapshi call)

**Defect.** The subscription and association routes send `externalId = <user id>_<plan>_<interval>` for every attempt of the same plan, so a lookup by `externalId` (section 1) could not tell attempts apart, and Fapshi neither rejects nor deduplicates a repeated reference. The bundle route already adds `Date.now()`.

**Proposal.** `<user id>_<plan>_<interval>_<suffix>` with the suffix `[a-z0-9]{6,12}`, total length well under Fapshi's 100 character limit (a UUID is 36). **Compatibility:** nothing in the repository parses or equates these external ids for the plan lanes (the confirmation looks the row up by `provider_transaction_id`; the webhook matches signup requests by their own `signup-<id>-<attempt>` form), and existing in-flight transactions keep their old reference, so historical rows are unaffected. A test must assert that no code path compares `externalId` for these lanes before the change is made.
**Held until approved:** the current implementation already protects these lanes without it (one open attempt, recorded before the call, uncertain never failed).

---

## 5. Historical Music references (a plan; nothing has been queried or changed)

Established earlier by read-only, aggregate-only checks: 61 music orders; every paid order that carries a Fapshi reference has its earnings row; 8 paid orders without one are 94 to 99 days old, have no reference and were marked by the artist; **6 unpaid orders hold a reference** (2 to 94 days old) whose provider status was never looked up.

Safe sequence (each step needs the owner's approval where marked):
1. Run query 1 of `read_only_reconciliation.sql` to list the six (ids, age; reference prefix only). *Owner.*
2. For each, ONE status lookup through the existing server path (`fapshiGetStatus`, read-only; the documented limit is 6 per minute per id). *Needs approval.* Record the answer; change nothing.
3. Decide per answer (the new music logic already does exactly this on the customer's next attempt, so doing it first only removes surprise):
   - SUCCESSFUL: the existing verified confirmation applies it (binding + amount) through `checkAndConfirmFapshiOrder`; if the binding refuses it, it becomes a `payment_review` case for a person.
   - PENDING / CREATED: leave it; the customer's next attempt resumes it.
   - FAILED / EXPIRED: nothing to do; the next attempt retires it (logged).
   - 400 / 404: before accepting "does not exist", confirm which credential mode the reference was created under (section 1).
4. Never delete, overwrite or auto-settle a historical row.

---

## 6. Recommended `vercel.json` cron additions (configuration: needs approval)

| Route | Purpose | Suggested schedule (Hobby: daily) |
|---|---|---|
| `/api/cron/reconcile-plan-payments` (built, not scheduled) | applies delayed plan / bundle / association payments through the existing path | `45 11 * * *` |
The other sweeps (`reconcile-product-payments`, `reconcile-church-gifts`, `music-delivery-retry`, `reconcile-signup-payments`) are already scheduled.

---

## 7. Recommended deployment sequence

1. Review and commit the branch (nothing else). Run the scope guards on the committed tree.
2. Deploy to a Preview environment with the sandbox credentials; exercise each lane by hand ONLY with Fapshi's documented sandbox test numbers (success MTN 670000000; failure MTN 670000001), including two quick taps and an airplane-mode retry. (No payment is started by this repository's tests.)
3. Confirm the host's real function duration / Fluid Compute setting (it is not visible in the repository) and that `CRON_SECRET` is set.
4. Deploy to production in a quiet period; watch the server log for `[music-pay]`, `[plan-pay]` and `plan_pay_*` events for 48 hours.
5. After a clean observation window: apply the church one-live-attempt migration and its application change; then the attempt-history migration.
6. With approval: schedule the plan sweep; run the six historical lookups; then the Fapshi lookup (section 1) and the externalId change (section 4), each behind its own review.
