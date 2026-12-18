// Start (or safely resume) the Mobile Money payment for ONE music order. Server only; every dependency is injected so the rules below run in a
// unit test with no network and no database. The route (src/app/api/music/orders/[id]/pay/route.ts) is a thin wrapper around this.
//
// What this exists to guarantee (it never changes how Fapshi is called: it receives the Fapshi functions as dependencies and calls them as they are):
//   1. An earlier attempt is never silently replaced. If the order already holds a transaction reference it is CHECKED first:
//        paid         -> the order is confirmed through the existing verified path and answered "already paid" (a late approval is never lost);
//        paid, but the verified path REFUSES it (another order's id, another amount) -> money has moved: answered "payment_review", NOTHING new is sent;
//        still open   -> RESUMED: no second prompt is sent (direct-pay transactions do not expire at Fapshi, so there is no age after which an open one is dead);
//        FAILED (final for direct pay) or EXPIRED, or Fapshi says the id does not exist (HTTP 400 / 404, "it means the transaction does not exist") ->
//                        a new attempt may start, and the retired reference is written to the server log;
//        cannot be checked right now (timeout, 5xx, 429, 403 ...) -> refused with a retryable answer: it says nothing about the transaction.
//   2. Every attempt has its OWN externalId (music-order-<order id>-<suffix>). Fapshi does not deduplicate or reject a repeated externalId and has no idempotency
//      keys, so uniqueness is OUR job. The binding (musicOrderPaymentBinding.ts) accepts that form and still refuses anything that is not this order's.
//   3. Two requests in the same moment cannot both send a prompt: the attempt is CLAIMED with a conditional update (updated_at, which nothing else writes) BEFORE
//      Fapshi is called, and the loser is told a payment is in progress. The claim of a retry also CLEARS the dead reference it replaces, in the same conditional
//      write, so "a claim exists and no reference is stored" means exactly one thing: an attempt may be in flight or its outcome is unknown. That single state is
//      held for NO_REFERENCE_COOLDOWN_MS, whether or not an older, finished attempt existed before it.
//   4. The result of every database write is checked. The new reference is saved only into the claimed (empty) slot, retried once, and if it still is not
//      confirmed the order is re-read before giving up (a write whose answer was lost may well have succeeded). Otherwise the answer is `not_recorded` and the
//      transaction id is logged.
//   5. Outcomes are told apart: a CLEAR refusal from Fapshi (a 4xx answer) gives the claim back (and the reference it retired) so a retry can go at once; anything
//      uncertain (timeout, lost connection, 5xx, unreadable reply, an unknown error) KEEPS the claim and answers "uncertain", never "failed".
//
// Remaining limits (they need a schema change or a Fapshi change, see docs/payment-reliability-plan.md): the history of retired references lives only in the
// server log, and a request that dies after Fapshi accepted it but before the reference was stored can only be recovered by listing the transactions Fapshi holds
// for this order (GET /transaction/{userId}), which needs a change to the Fapshi client.

import { musicOrderAttemptExternalId } from "@/lib/musicOrderPaymentBinding";
import { isClearProviderRefusal, isUnknownReference } from "@/lib/paymentErrors";

export const NO_REFERENCE_COOLDOWN_MS = 120_000; // a claim with no reference stored: a prompt may be out there

export type PayStartCode =
  | "started" | "resumed" | "alreadyPaid"
  | "invalid_input" | "wrong_method" | "currency_unsupported" | "invalid_amount" | "rejected"
  | "demo_checkout_disabled" | "not_found"
  | "payment_in_progress" | "payment_review" | "unavailable" | "provider_unavailable" | "temporarily_unavailable" | "uncertain" | "not_recorded";

export interface PayStartResult {
  status: number;
  body: { code: PayStartCode; started?: true; resumed?: true; alreadyPaid?: true; retryAfterSeconds?: number };
}

export interface MusicOrderForPay {
  id: string;
  total: number | string;
  payment_method: string;
  payment_status: string;
  pending_fapshi_trans_id: string | null;
  created_at: string;
  updated_at: string;
  profile: { username?: string | null; name?: string | null; currency?: string | null; is_demo?: boolean | null } | null;
}

export type SaveResult = "saved" | "conflict" | "error";

export interface MusicPayDeps {
  fapshiEnabled(): Promise<boolean>;
  getOrder(orderId: string): Promise<MusicOrderForPay | null>;
  /**
   * Conditional: only while updated_at and the stored reference are still what was read. When `expectRef` is not null the SAME write also clears that reference
   * (it is retired by this claim). true = this call won; "error" = the database failed (nothing was sent).
   */
  claim(orderId: string, a: { expectUpdatedAt: string; expectRef: string | null; newUpdatedAt: string }): Promise<boolean | "error">;
  /** Give the claim back (only if it is still ours and no new reference was stored), restoring the reference the claim retired. Best effort. */
  release(orderId: string, a: { claimedAt: string; restoreTo: string; restoreRef: string | null }): Promise<void>;
  /** Store the new reference into the claimed (empty) slot, only while the claim is still ours. */
  saveReference(orderId: string, a: { claimedAt: string; transId: string }): Promise<SaveResult>;
  /** The existing Fapshi calls, passed in unchanged. */
  directPay(p: { amount: number; phone: string; medium: string; userId: string; externalId: string; message: string }): Promise<{ transId: string }>;
  getStatus(transId: string): Promise<{ status: string }>;
  /** Optional read-only recovery of a reference that was never stored (see recover.ts). "attached" = the order now holds the reference of its attempt. */
  recoverReference?(order: MusicOrderForPay): Promise<"attached" | "ambiguous" | "nothing">;
  /** The existing verified confirmation (binding + amount checks, idempotent paid transition, earnings, receipt, delivery). Resolves the status it saw. */
  confirmPaid(orderId: string): Promise<string | null>;
  now(): number;
  newSuffix(): string;
  sleep(ms: number): Promise<void>;
  log(event: string, data?: Record<string, unknown>): void;
}

const MEDIA = ["mobile money", "orange money"];
const res = (status: number, code: PayStartCode, extra: Partial<PayStartResult["body"]> = {}): PayStartResult => ({ status, body: { code, ...extra } });

export async function startMusicPayment(deps: MusicPayDeps, orderId: string, input: { phone?: unknown; medium?: unknown }, opts: { recovered?: boolean } = {}): Promise<PayStartResult> {
  const phone = typeof input.phone === "string" ? input.phone.trim() : "";
  const medium = typeof input.medium === "string" ? input.medium : "";
  if (!phone || !MEDIA.includes(medium)) return res(400, "invalid_input");

  if (!(await deps.fapshiEnabled())) return res(503, "unavailable");

  const order = await deps.getOrder(orderId);
  if (!order) return res(404, "not_found");
  if (order.profile?.is_demo) return res(403, "demo_checkout_disabled");
  if (order.payment_status === "paid") return res(200, "alreadyPaid", { alreadyPaid: true });
  if (order.payment_method !== "mobile_money") return res(400, "wrong_method");
  if ((order.profile?.currency || "USD") !== "XAF") return res(400, "currency_unsupported");
  const amount = Math.round(Number(order.total));
  if (!Number.isFinite(amount) || amount <= 0) return res(400, "invalid_amount");

  // 1. An earlier attempt is looked at before anything new is sent.
  const expectRef = order.pending_fapshi_trans_id || null;
  if (expectRef) {
    let status: string;
    try {
      status = String((await deps.getStatus(expectRef)).status);
    } catch (err) {
      if (isUnknownReference(err)) {
        // Fapshi says no transaction with this id exists for this service (or the id is malformed): no money can have moved under it.
        status = "UNKNOWN_REFERENCE";
        deps.log("music_pay_reference_unknown_to_provider", { orderId, retiredReference: expectRef, httpStatus: (err as { httpStatus?: number }).httpStatus });
      } else {
        deps.log("music_pay_earlier_attempt_unchecked", { orderId, error: String((err as Error)?.message || err).slice(0, 120) });
        return res(503, "provider_unavailable");
      }
    }
    if (status === "SUCCESSFUL") {
      let confirmed: string | null = null;
      try {
        confirmed = await deps.confirmPaid(orderId);
      } catch (err) {
        deps.log("music_pay_confirm_failed", { orderId, error: String((err as Error)?.message || err).slice(0, 120) });
        return res(503, "provider_unavailable");
      }
      if (confirmed === "SUCCESSFUL") return res(200, "alreadyPaid", { alreadyPaid: true });
      // Fapshi says money was collected, but the verified path refuses it for THIS order (another order's id, or another amount). That is not a dead attempt:
      // the customer has paid something. Nothing new is sent; a person must look.
      deps.log("music_pay_successful_but_refused", { orderId, reference: expectRef });
      return res(409, "payment_review");
    }
    if (status !== "FAILED" && status !== "EXPIRED" && status !== "UNKNOWN_REFERENCE") {
      return res(200, "resumed", { resumed: true }); // still open (or a state we do not know): never a second prompt
    }
    deps.log("music_pay_reference_retired", { orderId, retiredReference: expectRef, finalStatus: status });
  }

  // 1b. A claim with no reference stored may be an attempt that Fapshi ACCEPTED but whose answer we never received. Before anything new can be sent, ask Fapshi (read-only) which
  //     transaction carries this order's attempt: exactly one match attaches its reference and the order is looked at again as an earlier attempt (checked, resumed or confirmed).
  //     Several candidates are never guessed between: a person must look.
  if (!expectRef && deps.recoverReference && !opts.recovered) {
    const recovered = await deps.recoverReference(order).catch((): "nothing" => "nothing");
    if (recovered === "attached") return startMusicPayment(deps, orderId, input, { recovered: true });
    if (recovered === "ambiguous") return res(409, "payment_review");
  }

  // 2. A claim with no reference stored means a request may still be in flight, or its outcome was never known. (A dead reference carries no hold of its own:
  //    the claim below clears it, so any later claim shows up here as "claimed, no reference".)
  const touched = order.updated_at !== order.created_at;
  const age = deps.now() - Date.parse(order.updated_at);
  if (!expectRef && touched && Number.isFinite(age) && age < NO_REFERENCE_COOLDOWN_MS) {
    return res(409, "payment_in_progress", { retryAfterSeconds: Math.max(1, Math.ceil((NO_REFERENCE_COOLDOWN_MS - Math.max(0, age)) / 1000)) });
  }

  // 3. Claim before anything is sent: of two simultaneous requests exactly one proceeds.
  const claimedAt = new Date(deps.now()).toISOString();
  const claim = await deps.claim(orderId, { expectUpdatedAt: order.updated_at, expectRef, newUpdatedAt: claimedAt });
  if (claim === "error") return res(503, "temporarily_unavailable"); // nothing was sent: safe to try again
  if (claim === false) return res(409, "payment_in_progress");

  // 4. Ask Fapshi. A clear refusal gives the claim back; anything uncertain keeps it.
  const externalId = musicOrderAttemptExternalId(orderId, deps.newSuffix());
  let transId: string;
  try {
    const out = await deps.directPay({
      amount,
      phone,
      medium,
      userId: orderId,
      externalId,
      message: `Ringo Connect — ${order.profile?.name || order.profile?.username || "artist"}`,
    });
    if (!out || typeof out.transId !== "string" || !out.transId) throw Object.assign(new Error("no transaction id returned"), { uncertain: true });
    transId = out.transId;
  } catch (err) {
    if (isClearProviderRefusal(err)) {
      deps.log("music_pay_refused_by_provider", { orderId, httpStatus: (err as { httpStatus?: number }).httpStatus });
      await deps.release(orderId, { claimedAt, restoreTo: order.updated_at, restoreRef: expectRef }).catch(() => undefined);
      return res(400, "rejected");
    }
    deps.log("music_pay_outcome_uncertain", { orderId, externalId, error: String((err as Error)?.message || err).slice(0, 120) });
    return res(503, "uncertain");
  }

  // 5. The reference is saved into the claimed slot, checked, retried once, and re-read before giving up.
  let saved = await deps.saveReference(orderId, { claimedAt, transId });
  if (saved === "error") {
    await deps.sleep(150);
    saved = await deps.saveReference(orderId, { claimedAt, transId });
  }
  if (saved !== "saved") {
    // A write whose answer was lost may have succeeded, and the retry then finds the slot already filled ("conflict"): look before concluding anything.
    const again = await deps.getOrder(orderId).catch(() => null);
    if (again && again.pending_fapshi_trans_id === transId) saved = "saved";
  }
  if (saved !== "saved") {
    // The transaction exists at Fapshi but is not on the order. The id is logged so it can be attached by hand; the customer is told the truth.
    deps.log("music_pay_reference_not_saved", { orderId, transId, externalId, reason: saved });
    return res(503, "not_recorded");
  }
  return res(200, "started", { started: true });
}
