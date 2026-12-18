// Is this Fapshi transaction really THE payment for this music order, for this amount?
//
// checkAndConfirmFapshiOrder used to accept ANY successful Fapshi transaction id stored on the order. music_orders is writable by the
// artist ("music_orders owner all" RLS), so an artist could store a real, successful transaction id (their own 100 XAF purchase) on an order
// they invented with any total, or raise the total of an order after paying it, and be credited a sale (and a payable earnings row) that nobody paid.
// The shop and protection checkouts already bind the provider transaction to the order and its amount (provider_amount_mismatch); this is the same rule.
//
// The pay route stamps every transaction it creates with an externalId that starts with `music-order-<order id>` and userId `<order id>`, and an amount of
// Math.round(order.total). Each attempt has its OWN externalId (`music-order-<order id>-<attempt suffix>`) so two attempts at the same order can never collide;
// the original un-suffixed `music-order-<order id>` (used by every attempt made before that change) is still accepted. Pure, no I/O.
export const musicOrderExternalId = (orderId: string) => `music-order-${orderId}`;

/** The externalId for ONE payment attempt: unique per attempt, still bound to the order. The suffix is lower-case letters and digits only. */
export const musicOrderAttemptExternalId = (orderId: string, suffix: string) => `music-order-${orderId}-${suffix}`;

const ATTEMPT_SUFFIX = /^[a-z0-9]{4,24}$/;

/** Is this externalId one of THIS order's attempts (the original form, or the base followed by '-' and a plain suffix)? Anything else, including `<base>x`, is refused. */
export function isMusicOrderExternalId(orderId: string, externalId: string | null | undefined): boolean {
  if (!orderId || typeof externalId !== "string") return false;
  const base = musicOrderExternalId(orderId);
  if (externalId === base) return true;
  return externalId.startsWith(`${base}-`) && ATTEMPT_SUFFIX.test(externalId.slice(base.length + 1));
}

export function fapshiTxMatchesMusicOrder(
  tx: { externalId?: string | null; userId?: string | null; amount?: number | null } | null | undefined,
  order: { id: string; total: number | string | null | undefined }
): boolean {
  if (!tx || !order?.id) return false;
  const bound =
    isMusicOrderExternalId(order.id, tx.externalId) || ((tx.externalId === null || tx.externalId === undefined) && tx.userId === order.id);
  if (!bound) return false;
  const paid = typeof tx.amount === "number" ? tx.amount : NaN;
  const owed = Number(order.total);
  if (!Number.isFinite(paid) || !Number.isFinite(owed) || owed <= 0) return false;
  return Math.round(paid) === Math.round(owed);
}
