// Recovery of a payment whose Fapshi transaction id we never stored (the request timed out, the reply was lost, or the id could not be saved).
// Server only; the lookup is injected so the rules run in a unit test with no network.
//
//   * The only question asked is "which transaction did THIS attempt create?" and the answer is a transaction id, nothing more. The id is then verified the normal way
//     (fapshiGetStatus: status SUCCESSFUL and the amount equal to what we asked for) by the lane's existing confirmation. This module never marks anything paid or failed.
//   * A transaction matches only if ALL of these hold: it is a collection (money in) when Fapshi says what kind it is; its externalId is the one this attempt sent; its amount
//     is the amount this attempt asked for; and, when Fapshi reports a userId, it is the userId this attempt sent.
//   * Exactly one distinct match is "one". Several distinct matches are "ambiguous" and nothing is guessed. No match is "none": the list's pagination and retention are not
//     documented by Fapshi, so "none" is NOT proof that nothing was charged, and callers must leave the attempt as it is. A lookup that fails is "unknown".

import type { FapshiTransaction } from "@/lib/fapshi";

export type AttemptLookup =
  | { kind: "one"; transId: string }
  | { kind: "none" }
  | { kind: "ambiguous"; count: number }
  | { kind: "unknown" };

export interface AttemptQuery {
  /** The userId this attempt sent to Fapshi (the transaction list is scoped to it). */
  userId: string;
  /** Does this externalId belong to THIS attempt? Exact match for a unique-per-attempt reference. */
  isAttemptExternalId: (externalId: string) => boolean;
  /** The amount (whole XAF) this attempt asked for. */
  amount: number;
  /** Optional extra filter for lanes where one order has several attempts: e.g. ignore attempts Fapshi reports as FAILED or EXPIRED, which are finished and cannot be this one. */
  accept?: (tx: FapshiTransaction) => boolean;
}

export function matchAttemptTransactions(list: FapshiTransaction[] | null | undefined, q: AttemptQuery): AttemptLookup {
  if (!Array.isArray(list)) return { kind: "unknown" };
  const owed = Number(q.amount);
  if (!Number.isFinite(owed)) return { kind: "unknown" };
  const ids = new Set<string>();
  for (const tx of list) {
    if (!tx || typeof tx.transId !== "string" || !tx.transId) continue;
    if (typeof tx.externalId !== "string" || !q.isAttemptExternalId(tx.externalId)) continue;
    if (tx.transType !== undefined && tx.transType !== null && tx.transType !== "Collection") continue;
    if (Number(tx.amount) !== owed) continue;
    if (typeof tx.userId === "string" && tx.userId && tx.userId !== q.userId) continue;
    if (q.accept && !q.accept(tx)) continue;
    ids.add(tx.transId);
  }
  if (ids.size === 1) return { kind: "one", transId: [...ids][0] };
  if (ids.size === 0) return { kind: "none" };
  return { kind: "ambiguous", count: ids.size };
}

/** Looks the attempt up through the injected list function. Never throws. */
export async function lookupAttemptTransaction(list: (userId: string) => Promise<FapshiTransaction[]>, q: AttemptQuery): Promise<AttemptLookup> {
  try {
    return matchAttemptTransactions(await list(q.userId), q);
  } catch {
    return { kind: "unknown" };
  }
}

/** The shared default: the real read-only Fapshi lookup. Imported lazily so unit tests never load the Fapshi client. */
export async function fapshiAttemptLookup(q: AttemptQuery): Promise<AttemptLookup> {
  const { fapshiListTransactionsByUser } = await import("@/lib/fapshi");
  return lookupAttemptTransaction((userId) => fapshiListTransactionsByUser(userId, { timeoutMs: 5000, retryDelaysMs: [] }), q);
}
