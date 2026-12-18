// Start (or safely resume) ONE Mobile Money plan payment: a subscription upgrade, a Card + Subscription bundle or an Association plan. Server only; every dependency is
// injected so the rules below run in a unit test with no network and no database. The three initiate routes are thin wrappers around this.
//
// It never changes how Fapshi is called: the existing `fapshiDirectPay` is passed in and receives the arguments the routes always sent. The one addition is the externalId: the route's own
// reference gets this attempt's random id appended, so every attempt has a UNIQUE reference (Fapshi neither deduplicates nor rejects a repeated one) and a payment whose transaction id was
// never stored can be found again (src/lib/fapshiRecovery.ts, used by the reconcile-plan-payments sweep).
// What it adds around that call:
//   1. An attempt that is already open is RESUMED, never repeated. A pending row with a real transaction id for the same user and plan, started in the last 15 minutes, is
//      answered with that transaction id (the browser polls it exactly as it polls a new one). An attempt whose outcome is unknown (see 3) blocks a new one for the same window.
//   2. The attempt is RECORDED BEFORE Fapshi is asked: a pending row with a placeholder reference ("attempt-<random>"). Two requests in the same moment each insert one and
//      read back: only the earliest row proceeds, the other gives its row up and sends nothing.
//   3. Outcomes are told apart. A CLEAR refusal (src/lib/paymentErrors.ts) marks the placeholder failed and answers "rejected". Anything else (timeout, lost connection, 5xx,
//      unreadable reply, an ambiguous 4xx, an unknown error) is UNCERTAIN: the placeholder stays pending, so no second prompt can follow, and the answer is "uncertain", never "failed".
//   4. The real transaction id REPLACES the placeholder in the same row (conditional, checked, retried once, re-read before giving up). The confirmation paths (the status route,
//      the webhook, applySuccessfulPayment) look the row up by that id, so a payment whose id was never stored could never be applied: that case is answered "not_recorded" and the id is logged.
//   5. Provider and database text never reaches the customer.
//
// Recovery: a request that dies after Fapshi accepted it but before its id was stored is recovered by the reconcile-plan-payments sweep, through Fapshi's own read-only lookup by userId,
// and then verified (status SUCCESSFUL and the amount) like any other payment. See docs/payment-reliability-deployment.md.

import { isClearProviderRefusal } from "@/lib/paymentErrors";

export const PLAN_ATTEMPT_WINDOW_MS = 15 * 60_000;
export const ATTEMPT_PLACEHOLDER_PREFIX = "attempt-";

/** Fapshi accepts externalIds of [a-zA-Z0-9-_]{1,100}. The attempt's random id (the placeholder without its prefix) is appended after an underscore; the route's own reference is shortened if needed so the id always fits. */
export function planAttemptExternalId(base: string, attemptId: string): string {
  const suffix = `_${attemptId.startsWith(ATTEMPT_PLACEHOLDER_PREFIX) ? attemptId.slice(ATTEMPT_PLACEHOLDER_PREFIX.length) : attemptId}`;
  const cleaned = String(base).replace(/[^a-zA-Z0-9_-]/g, "-");
  return `${cleaned.slice(0, Math.max(1, 100 - suffix.length))}${suffix}`;
}

export type PlanPayCode = "started" | "resumed" | "rejected" | "payment_in_progress" | "uncertain" | "not_recorded" | "temporarily_unavailable";

export interface PlanPayResult {
  status: number;
  body: { code: PlanPayCode; error?: string; transId?: string; resumed?: true };
}

export interface PlanAttemptRow {
  id: string;
  provider_transaction_id: string | null;
  created_at: string;
}

export interface PlanPayInput {
  userId: string;
  /** What the payment row stores in plan_name (a plan name, or the "card_bundle:<plan>:<days>" sentinel). */
  planName: string;
  interval: "monthly" | "yearly";
  amount: number;
  /** The existing Fapshi arguments, built by the route exactly as before. */
  directPay: { amount: number; phone: string; medium: string; userId: string; externalId: string; message: string };
}

export type RecordResult = "saved" | "conflict" | "error";

export interface PlanPayDeps {
  /** Pending Fapshi rows for this user, plan and interval created at or after `sinceIso`, oldest first (ties by id). null = the database could not be read. */
  findOpen(a: { userId: string; planName: string; interval: string; sinceIso: string }): Promise<PlanAttemptRow[] | null>;
  /** Insert the placeholder row. null = it was not stored (nothing was sent). */
  reserve(a: { userId: string; planName: string; interval: string; amount: number; attemptId: string }): Promise<{ id: string } | null>;
  /** Give the placeholder up (status failed) while it is still ours and pending. Best effort. */
  release(a: { rowId: string; attemptId: string }): Promise<void>;
  /** Put the real transaction id into the placeholder row, only while it is still ours and pending. */
  record(a: { rowId: string; attemptId: string; transId: string }): Promise<RecordResult>;
  /** The row as stored now (to settle a write whose answer was lost). */
  readRow(rowId: string): Promise<{ provider_transaction_id: string | null } | null>;
  /** The existing Fapshi call, passed in unchanged. */
  fapshiDirectPay(p: PlanPayInput["directPay"]): Promise<{ transId: string }>;
  now(): number;
  newAttemptId(): string;
  sleep(ms: number): Promise<void>;
  log(event: string, data?: Record<string, unknown>): void;
}

// Generic, English-only server text (the browser maps `code` to its own English / French copy; this is only the fallback). No provider or database text.
const TEXT: Record<Exclude<PlanPayCode, "started" | "resumed">, string> = {
  rejected: "Payment could not be started",
  payment_in_progress: "A payment request is already waiting on your phone.",
  uncertain: "We could not confirm that your payment request was sent. Please check your phone and wait a few minutes before trying again.",
  not_recorded: "Your payment request was sent but we could not record it. Please do not pay again; contact support.",
  temporarily_unavailable: "Payment could not be started right now. Please try again in a moment.",
};
const res = (status: number, code: PlanPayCode, extra: Partial<PlanPayResult["body"]> = {}): PlanPayResult => ({
  status,
  body: { code, ...(code === "started" || code === "resumed" ? {} : { error: TEXT[code] }), ...extra },
});

const isReal = (r: PlanAttemptRow) => !!r.provider_transaction_id && !r.provider_transaction_id.startsWith(ATTEMPT_PLACEHOLDER_PREFIX);

/** What an already-open attempt means for a new request. */
function answerFor(open: PlanAttemptRow[]): PlanPayResult {
  const real = open.find(isReal);
  if (real) return res(200, "resumed", { transId: real.provider_transaction_id as string, resumed: true });
  return res(409, "payment_in_progress");
}

export async function startPlanPayment(deps: PlanPayDeps, input: PlanPayInput): Promise<PlanPayResult> {
  const key = { userId: input.userId, planName: input.planName, interval: input.interval };
  const sinceIso = new Date(deps.now() - PLAN_ATTEMPT_WINDOW_MS).toISOString();

  // 1. An open attempt is followed, never repeated.
  const open = await deps.findOpen({ ...key, sinceIso }).catch(() => null);
  if (open === null) return res(503, "temporarily_unavailable"); // unknown is not "none": nothing is sent
  if (open.length > 0) return answerFor(open);

  // 2. Record the attempt before anything is sent; of two simultaneous requests only the earliest row goes on.
  const attemptId = `${ATTEMPT_PLACEHOLDER_PREFIX}${deps.newAttemptId()}`;
  const mine = await deps.reserve({ ...key, amount: input.amount, attemptId }).catch(() => null);
  if (!mine) return res(503, "temporarily_unavailable");
  const race = await deps.findOpen({ ...key, sinceIso }).catch(() => null);
  if (race === null) {
    await deps.release({ rowId: mine.id, attemptId }).catch(() => undefined);
    return res(503, "temporarily_unavailable");
  }
  if (race.length > 0 && race[0].id !== mine.id) {
    await deps.release({ rowId: mine.id, attemptId }).catch(() => undefined);
    return answerFor(race.filter((r) => r.id !== mine.id));
  }

  // 3. Ask Fapshi, exactly as before. A clear refusal gives the placeholder up; anything uncertain keeps it.
  let transId: string;
  try {
    // Every attempt carries its OWN reference (the route's reference + this attempt's random id): Fapshi neither deduplicates nor rejects a repeated externalId, and a unique one is what lets a
    // payment whose transaction id was never stored be found again (fapshiRecovery.ts). Nothing else about the request changes.
    const out = await deps.fapshiDirectPay({ ...input.directPay, externalId: planAttemptExternalId(input.directPay.externalId, attemptId) });
    if (!out || typeof out.transId !== "string" || !out.transId) throw Object.assign(new Error("no transaction id returned"), { uncertain: true });
    transId = out.transId;
  } catch (err) {
    if (isClearProviderRefusal(err)) {
      deps.log("plan_pay_refused_by_provider", { rowId: mine.id, httpStatus: (err as { httpStatus?: number }).httpStatus });
      await deps.release({ rowId: mine.id, attemptId }).catch(() => undefined);
      return res(400, "rejected");
    }
    deps.log("plan_pay_outcome_uncertain", { rowId: mine.id, error: String((err as Error)?.message || err).slice(0, 120) });
    return res(503, "uncertain");
  }

  // 4. The real transaction id replaces the placeholder: checked, retried once, re-read before giving up.
  let saved = await deps.record({ rowId: mine.id, attemptId, transId });
  if (saved === "error") {
    await deps.sleep(150);
    saved = await deps.record({ rowId: mine.id, attemptId, transId });
  }
  if (saved !== "saved") {
    const again = await deps.readRow(mine.id).catch(() => null);
    if (again && again.provider_transaction_id === transId) saved = "saved";
  }
  if (saved !== "saved") {
    deps.log("plan_pay_reference_not_saved", { rowId: mine.id, transId, reason: saved });
    return res(503, "not_recorded");
  }
  return res(200, "started", { transId });
}
