// Safety-net sweep for subscription, Card + Subscription bundle and Association payments: finds a payment that succeeded at Fapshi while nothing on our side was watching
// (the customer closed the tab and the webhook did not apply it) and applies it through the SAME idempotent path the customer's own poll uses (applySuccessfulPayment).
// Server only; every dependency is injected so the rules run in a unit test with no network and no database.
//
//   * It only looks at pending Fapshi rows that already hold a REAL transaction id, started in the last RECONCILE_LOOKBACK_DAYS days (newest first, at most RECONCILE_BATCH per run).
//     Attempts whose id was never stored (the "attempt-<random>" placeholder, an uncertain start) cannot be asked about: they are only COUNTED, so they can be seen.
//   * A payment is applied only when Fapshi itself says SUCCESSFUL for that id and its amount equals the amount recorded on our row when the attempt started. A different amount is
//     NOT applied and is counted for a person to look at. It never sets a status itself: FAILED / EXPIRED are recorded through the existing markFailedPayment, everything else is left alone.
//   * One bad row never stops the run, a status lookup that fails (timeout, 429, 5xx) leaves the row pending for the next run, and the response carries counts only.

import type { AttemptLookup, AttemptQuery } from "@/lib/fapshiRecovery";

export const RECONCILE_BATCH = 25;
export const RECONCILE_LOOKBACK_DAYS = 7;
export const PLACEHOLDER_PREFIX = "attempt-";
const PLACEHOLDER_GRACE_MS = 15 * 60_000;
const RECOVERY_MIN_AGE_MS = 45_000; // an attempt younger than this may still be inside its own request
const RECOVERY_LOOKUPS_PER_RUN = 10;

export interface PendingPlanPayment {
  id: string;
  user_id?: string | null;
  provider_transaction_id: string | null;
  amount: number | string | null;
  created_at: string;
}

export interface ReconcilePlanDeps {
  /** Pending Fapshi rows created at or after `sinceIso`, newest first. null = the database could not be read. */
  listPending(a: { sinceIso: string; limit: number }): Promise<PendingPlanPayment[] | null>;
  /** Optional read-only recovery: which transaction did the attempt with this reference create? (fapshiRecovery.ts) */
  findAttempt?(q: AttemptQuery): Promise<AttemptLookup>;
  /** Conditional: stores the recovered id on the row only while it still holds that placeholder and is pending. true = stored. */
  attach?(a: { rowId: string; placeholder: string; transId: string }): Promise<boolean>;
  /** The existing read-only Fapshi status call, bounded by the caller. */
  getStatus(transId: string): Promise<{ status: string; amount?: number | null }>;
  /** The existing idempotent confirmation (grants the plan, claims the row, notifies once). */
  apply(transId: string): Promise<{ applied: boolean }>;
  /** The existing failure recording (never downgrades a successful row). */
  markFailed(transId: string): Promise<void>;
  now(): number;
}

export interface ReconcilePlanSummary {
  checked: number;
  applied: number;
  alreadyApplied: number;
  failed: number;
  stillOpen: number;
  amountMismatch: number;
  unchecked: number;
  placeholdersStale: number;
  recovered: number;
  ambiguous: number;
}

export async function reconcilePlanPayments(deps: ReconcilePlanDeps): Promise<ReconcilePlanSummary> {
  const out: ReconcilePlanSummary = { checked: 0, applied: 0, alreadyApplied: 0, failed: 0, stillOpen: 0, amountMismatch: 0, unchecked: 0, placeholdersStale: 0, recovered: 0, ambiguous: 0 };
  const now = deps.now();
  const sinceIso = new Date(now - RECONCILE_LOOKBACK_DAYS * 86_400_000).toISOString();
  const rows = await deps.listPending({ sinceIso, limit: RECONCILE_BATCH * 4 });
  if (rows === null) throw new Error("payment_transactions could not be read");

  let asked = 0;
  let lookups = 0;
  for (const row of rows) {
    let id = row.provider_transaction_id;
    if (!id) continue;
    if (id.startsWith(PLACEHOLDER_PREFIX)) {
      // The attempt may have reached Fapshi but its id was never stored. The placeholder itself is NEVER sent to Fapshi. Instead the attempt's own unique reference (the placeholder's random
      // id is its suffix) is looked up in the transactions Fapshi holds for this user: exactly one match (same reference, user and amount) stores the real id, which then goes through the
      // normal verification below. No match, several matches or a failed lookup leave the row pending (never failed): the list's completeness is not documented by Fapshi.
      const age = now - Date.parse(row.created_at);
      let recovered: string | null = null;
      if (deps.findAttempt && deps.attach && row.user_id && age > RECOVERY_MIN_AGE_MS && lookups < RECOVERY_LOOKUPS_PER_RUN) {
        lookups++;
        const hex = id.slice(PLACEHOLDER_PREFIX.length);
        const userId = row.user_id;
        const found = await deps.findAttempt({ userId, amount: Number(row.amount), isAttemptExternalId: (e) => e.startsWith(userId) && e.endsWith(`_${hex}`) }).catch((): { kind: "unknown" } => ({ kind: "unknown" }));
        if (found.kind === "one") {
          if (await deps.attach({ rowId: row.id, placeholder: id, transId: found.transId }).catch(() => false)) {
            out.recovered++;
            recovered = found.transId;
          }
        } else if (found.kind === "ambiguous") out.ambiguous++;
      }
      if (!recovered) {
        // counted once its hold (15 minutes) is over
        if (age > PLACEHOLDER_GRACE_MS) out.placeholdersStale++;
        continue;
      }
      id = recovered;
    }
    if (id.startsWith("manual-") || asked >= RECONCILE_BATCH) continue;
    asked++;
    out.checked++;
    try {
      const tx = await deps.getStatus(id);
      const status = String(tx?.status);
      if (status === "SUCCESSFUL") {
        const paid = typeof tx.amount === "number" ? tx.amount : NaN;
        const owed = Number(row.amount);
        if (!Number.isFinite(paid) || !Number.isFinite(owed) || paid !== owed) {
          out.amountMismatch++;
          continue;
        }
        const r = await deps.apply(id);
        if (r.applied) out.applied++;
        else out.alreadyApplied++;
      } else if (status === "FAILED" || status === "EXPIRED") {
        await deps.markFailed(id);
        out.failed++;
      } else {
        out.stillOpen++;
      }
    } catch {
      out.unchecked++;
    }
  }
  return out;
}
