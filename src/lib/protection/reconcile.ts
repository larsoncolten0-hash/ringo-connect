// Reconciliation sweep for Protection payments: finds a payment that may have succeeded while nobody was watching (the customer closed the tab) and settles it. It contains NO
// settlement logic of its own: every transaction goes through checkProtectionPayment(), i.e. the same lost-reference recovery, provider check, amount verification, idempotent
// settlement and lazy expiry the customer's own polling uses. Running it twice, or alongside a customer's poll, cannot protect a transaction twice.

import { LATE_CONFIRMATION_LOOKBACK_HOURS, RECONCILE_CONCURRENCY, RECONCILE_MAX_TRANSACTIONS_PER_RUN, RECONCILE_TIME_BUDGET_MS } from "./checkoutConstants";
import { checkProtectionPayment } from "./checkPayment";
import type { ProtectionCheckoutDeps } from "./checkoutTypes";

export interface ProtectionReconcileSummary {
  examined: number;
  succeeded: number;
  pending: number;
  failed: number;
  expired: number;
  not_started: number;
  errors: number;
  /** true when the time budget ran out before every candidate was examined */
  budget_exhausted: boolean;
}

export async function reconcileProtectionPayments(
  deps: ProtectionCheckoutDeps,
  opts: { maxTransactions?: number; concurrency?: number; timeBudgetMs?: number; clockMs?: () => number } = {}
): Promise<ProtectionReconcileSummary> {
  const max = Math.max(1, Math.min(opts.maxTransactions ?? RECONCILE_MAX_TRANSACTIONS_PER_RUN, 100));
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? RECONCILE_CONCURRENCY, 10));
  const budget = opts.timeBudgetMs ?? RECONCILE_TIME_BUDGET_MS;
  const clock = opts.clockMs ?? Date.now;
  const started = clock();

  const summary: ProtectionReconcileSummary = { examined: 0, succeeded: 0, pending: 0, failed: 0, expired: 0, not_started: 0, errors: 0, budget_exhausted: false };
  const since = new Date(deps.now().getTime() - LATE_CONFIRMATION_LOOKBACK_HOURS * 3_600_000).toISOString();
  const ids = [...new Set(await deps.store.listReconcilableProtectionTransactionIds({ sinceIso: since, limit: max }))].slice(0, max);

  for (let i = 0; i < ids.length; i += concurrency) {
    if (clock() - started >= budget) {
      summary.budget_exhausted = true;
      break;
    }
    await Promise.all(
      ids.slice(i, i + concurrency).map(async (id) => {
        try {
          const r = await checkProtectionPayment(deps, id);
          summary.examined++;
          if (!r.ok) summary.errors++;
          else summary[r.data.status]++;
        } catch (err) {
          summary.examined++;
          summary.errors++;
          deps.log("protection_reconcile_error", { transactionId: id, error: String((err as Error)?.message || err).slice(0, 160) });
        }
      })
    );
  }
  return summary;
}
