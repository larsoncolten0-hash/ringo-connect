// Durable payment-attempt history: an append-only record of the moments that matter when a payment is unclear (an uncertain start, a refusal, a reference that could not be stored, a reference
// recovered later, an ambiguous match that needs a person). It is written BESIDE the existing flows and nothing reads it to decide anything, so a payment never depends on it.
//   * Best effort and silent: any failure (the table not created yet, the database down) is swallowed. It can never turn a payment into an error.
//   * Server only. It stores ids, the lane, the event and (when we have it) the provider's transaction id. Never a phone number, name, email, amount owed by a person, provider reply or secret.
//   * The table is created by supabase/migrations/2027-01-22_payment_attempts.sql (insert-only: a trigger refuses UPDATE and DELETE; row level security with no policy, so only the server can use it).

import { createAdminClient } from "@/lib/supabase/server";

export type AttemptLane = "music" | "shop" | "protection" | "church_gift" | "plan";
export type AttemptEvent = "started" | "resumed" | "rejected" | "uncertain" | "not_recorded" | "reference_retired" | "confirmed" | "failed" | "recovered" | "needs_review";

export interface AttemptEntry {
  lane: AttemptLane;
  subjectId: string;
  event: AttemptEvent;
  providerTransactionId?: string | null;
  httpStatus?: number | null;
}

/** Fire and forget. Never throws, never blocks the payment. */
export function recordPaymentAttempt(e: AttemptEntry): void {
  if (!e.subjectId) return;
  void (async () => {
    try {
      const admin = createAdminClient();
      await admin.from("payment_attempts").insert({
        lane: e.lane,
        subject_id: String(e.subjectId).slice(0, 80),
        provider: "fapshi",
        event: e.event,
        provider_transaction_id: e.providerTransactionId ? String(e.providerTransactionId).slice(0, 80) : null,
        http_status: typeof e.httpStatus === "number" ? e.httpStatus : null,
      });
    } catch {
      /* history is a convenience: never an error for the payment */
    }
  })();
}

type Data = Record<string, unknown> | undefined;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

interface Rule {
  lane: AttemptLane;
  event: (d: Data) => AttemptEvent | null;
  subject: string[];
}
const uncertainOrRejected = (d: Data): AttemptEvent => (d?.uncertain === false ? "rejected" : "uncertain");
const recoveredIfSaved = (d: Data): AttemptEvent | null => (d?.saved === false || d?.attached === false ? null : "recovered");

// The log events the payment lanes already emit, mapped to a history event. Anything not listed here is not recorded.
const RULES: Record<string, Rule> = {
  product_provider_direct_pay_failed: { lane: "shop", event: uncertainOrRejected, subject: ["paymentId", "orderId"] },
  product_lost_reference_recovered: { lane: "shop", event: recoveredIfSaved, subject: ["paymentId"] },
  product_lost_reference_ambiguous: { lane: "shop", event: () => "needs_review", subject: ["paymentId"] },
  protection_provider_direct_pay_failed: { lane: "protection", event: uncertainOrRejected, subject: ["paymentId", "transactionId"] },
  protection_lost_reference_recovered: { lane: "protection", event: recoveredIfSaved, subject: ["paymentId"] },
  protection_lost_reference_ambiguous: { lane: "protection", event: () => "needs_review", subject: ["paymentId"] },
  church_gift_direct_pay_failed: { lane: "church_gift", event: uncertainOrRejected, subject: ["giftId"] },
  church_gift_lost_reference_recovered: { lane: "church_gift", event: recoveredIfSaved, subject: ["giftId"] },
  church_gift_lost_reference_ambiguous: { lane: "church_gift", event: () => "needs_review", subject: ["giftId"] },
  music_pay_outcome_uncertain: { lane: "music", event: () => "uncertain", subject: ["orderId"] },
  music_pay_refused_by_provider: { lane: "music", event: () => "rejected", subject: ["orderId"] },
  music_pay_reference_not_saved: { lane: "music", event: () => "not_recorded", subject: ["orderId"] },
  music_pay_reference_retired: { lane: "music", event: () => "reference_retired", subject: ["orderId"] },
  music_lost_reference_recovered: { lane: "music", event: recoveredIfSaved, subject: ["orderId"] },
  music_lost_reference_ambiguous: { lane: "music", event: () => "needs_review", subject: ["orderId"] },
  plan_pay_refused_by_provider: { lane: "plan", event: () => "rejected", subject: ["rowId"] },
  plan_pay_outcome_uncertain: { lane: "plan", event: () => "uncertain", subject: ["rowId"] },
  plan_pay_reference_not_saved: { lane: "plan", event: () => "not_recorded", subject: ["rowId"] },
  plan_pay_reference_recovered: { lane: "plan", event: () => "recovered", subject: ["rowId"] },
};

/** Called from each lane's existing log function: records the event if it is one of the listed ones. Never throws. */
export function recordAttemptFromLog(event: string, data?: Record<string, unknown>): void {
  try {
    const rule = RULES[event];
    if (!rule) return;
    const kind = rule.event(data);
    if (!kind) return;
    const subjectId = rule.subject.map((k) => str(data?.[k])).find(Boolean) || "";
    recordPaymentAttempt({
      lane: rule.lane,
      subjectId,
      event: kind,
      providerTransactionId: str(data?.transId) || null,
      httpStatus: typeof data?.httpStatus === "number" ? (data.httpStatus as number) : null,
    });
  } catch {
    /* never an error for the payment */
  }
}
