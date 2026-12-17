// Admin Financial Overview (Phase 1): how much evidence there is that a payout marked "paid" was really disbursed. Pure (no database, no network, no provider call).
//
// Three labels, and nothing is "verified" or "attested" by default:
//   provider_verified  - a provider confirmation WAS obtained for this payout and it matches: the transaction id is the payout's own, it is a Payout transaction,
//                        it is SUCCESSFUL, the amount equals the payout amount, the currency is XAF (Fapshi reports no currency and only disburses XAF), and the external
//                        reference is the one this payout was sent with. A transaction id alone, or an admin note, is never proof.
//   manually_attested  - there is an IDENTIFIABLE manual administrative action in the audit history for this payout (the manual "mark paid" route's own audit row).
//                        A missing provider transaction id is NOT such evidence: it only means no provider reference was recorded.
//   unverified         - everything else marked paid: the records cannot establish that the money left, or how it was recorded as paid.
//
// Phase 1 never obtains a provider confirmation (no bulk or live verification), so `provider_verified` is reachable only when a caller supplies one.
export type PayoutProgram = "music" | "shop" | "affiliate" | "ambassador" | "church";
export type PayoutEvidenceClass = "provider_verified" | "manually_attested" | "unverified";
export type PayoutEvidenceReason =
  | "provider_confirmation_matches"
  | "manual_admin_action_in_audit_history"
  | "provider_id_without_stored_confirmation"
  | "no_provider_id_and_no_manual_audit_record";

export type ProviderConfirmation = {
  transId: string;
  transType?: string | null;
  status: string;
  amount: number;
  externalId?: string | null;
};

export type PaidPayoutRecord = {
  program: PayoutProgram;
  id: string;
  amount: number;
  currency: string;
  fapshiTransId: string | null;
  /** The audit history holds an identifiable manual "mark paid" administrative action for this payout. Absence of a record (or an unreadable audit history) is false. */
  manualAuditRecordFound: boolean;
};

/** The reference the existing send route gives Fapshi for each program. Null where the reference is not derivable from the payout id (ambassador, church): those can never be provider-verified from this function. */
export function expectedExternalId(program: PayoutProgram, payoutId: string): string | null {
  switch (program) {
    case "music":
      return `music-payout-${payoutId}`;
    case "shop":
      return `shop-payout-${payoutId}`;
    case "affiliate":
      return `affiliate-payout-${payoutId}`;
    default:
      return null;
  }
}

export function classifyPaidPayout(payout: PaidPayoutRecord, confirmation?: ProviderConfirmation | null): { evidence: PayoutEvidenceClass; reason: PayoutEvidenceReason } {
  if (confirmation && payout.fapshiTransId) {
    const expected = expectedExternalId(payout.program, payout.id);
    const matches =
      confirmation.transId === payout.fapshiTransId &&
      confirmation.transType === "Payout" &&
      confirmation.status === "SUCCESSFUL" &&
      Number.isFinite(confirmation.amount) &&
      Math.round(confirmation.amount) === Math.round(Number(payout.amount)) &&
      String(payout.currency).toUpperCase() === "XAF" &&
      expected !== null &&
      confirmation.externalId === expected;
    if (matches) return { evidence: "provider_verified", reason: "provider_confirmation_matches" };
  }
  if (payout.manualAuditRecordFound) return { evidence: "manually_attested", reason: "manual_admin_action_in_audit_history" };
  return { evidence: "unverified", reason: payout.fapshiTransId ? "provider_id_without_stored_confirmation" : "no_provider_id_and_no_manual_audit_record" };
}
