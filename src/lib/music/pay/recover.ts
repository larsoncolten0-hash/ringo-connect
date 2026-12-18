// Recovery of a Music payment whose Fapshi transaction reference was never stored on the order (the request timed out, the reply was lost, or the reference could not be saved).
// Server only. Read-only towards Fapshi: it asks which transactions exist for THIS order (GET /transaction/{userId}, userId = the order id) and only ever ATTACHES a reference to the
// order. The attached reference is then verified by the existing path (checkAndConfirmFapshiOrder: Fapshi status SUCCESSFUL, the order's own externalId binding and the amount)
// before the order is marked paid, earnings are recorded or anything is delivered. Several candidate transactions are never guessed between.

import { isMusicOrderExternalId } from "@/lib/musicOrderPaymentBinding";
import { recordAttemptFromLog } from "@/lib/paymentAttempts";
import { lookupAttemptTransaction, type AttemptLookup, type AttemptQuery } from "@/lib/fapshiRecovery";

/** An attempt younger than this may still be inside its own pay request: it is not looked up yet. */
export const MUSIC_RECOVERY_MIN_AGE_MS = 45_000;

export interface RecoverableMusicOrder {
  id: string;
  total: number | string;
  payment_method: string;
  payment_status: string | null;
  pending_fapshi_trans_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface MusicRecoveryDeps {
  find(q: AttemptQuery): Promise<AttemptLookup>;
  /** Conditional: only while the order still has no reference and its marker (updated_at) is unchanged. true = attached. */
  attach(orderId: string, a: { expectUpdatedAt: string; transId: string }): Promise<boolean>;
  now(): number;
  log(event: string, data?: Record<string, unknown>): void;
}

/** Does this order look like "an attempt may have been accepted but its reference was never stored"? */
export function hasLostReferenceShape(o: RecoverableMusicOrder, nowMs: number): boolean {
  if (o.payment_method !== "mobile_money" || o.payment_status === "paid" || o.pending_fapshi_trans_id) return false;
  if (o.updated_at === o.created_at) return false; // never claimed: nothing was ever sent
  const age = nowMs - Date.parse(o.updated_at);
  return Number.isFinite(age) && age > MUSIC_RECOVERY_MIN_AGE_MS;
}

export async function recoverMusicReference(deps: MusicRecoveryDeps, order: RecoverableMusicOrder): Promise<"attached" | "ambiguous" | "nothing"> {
  if (!hasLostReferenceShape(order, deps.now())) return "nothing";
  const amount = Math.round(Number(order.total));
  if (!Number.isFinite(amount) || amount <= 0) return "nothing";
  const r = await deps.find({
    userId: order.id,
    amount,
    isAttemptExternalId: (id) => isMusicOrderExternalId(order.id, id),
    // finished attempts (FAILED / EXPIRED) of this order are not the one we are looking for: an order can have several attempts over time
    accept: (tx) => tx.status !== "FAILED" && tx.status !== "EXPIRED",
  });
  if (r.kind === "ambiguous") {
    deps.log("music_lost_reference_ambiguous", { orderId: order.id, matches: r.count });
    return "ambiguous";
  }
  if (r.kind !== "one") return "nothing";
  const attached = await deps.attach(order.id, { expectUpdatedAt: order.updated_at, transId: r.transId }).catch(() => false);
  deps.log("music_lost_reference_recovered", { orderId: order.id, attached });
  return attached ? "attached" : "nothing";
}

/** The real dependencies. */
export function buildMusicRecoveryDeps(admin: any): MusicRecoveryDeps {
  return {
    async find(q) {
      const { fapshiAttemptLookup } = await import("@/lib/fapshiRecovery");
      return fapshiAttemptLookup(q);
    },
    async attach(orderId, { expectUpdatedAt, transId }) {
      const { data, error } = await admin
        .from("music_orders")
        .update({ pending_fapshi_trans_id: transId })
        .eq("id", orderId)
        .eq("updated_at", expectUpdatedAt)
        .is("pending_fapshi_trans_id", null)
        .select("id");
      if (error) return false;
      return (data?.length ?? 0) > 0;
    },
    now: () => Date.now(),
    log: (event, data) => {
      console.warn(`[music-pay] ${event}`, data ?? {});
      recordAttemptFromLog(event, data);
    },
  };
}

export { lookupAttemptTransaction };
