// Admin Financial Overview (Phase 1): builds the whole overview from the EXISTING ledgers. Read-only: it reads through ledgers.ts and never writes, never calls a provider and never
// repairs, creates or changes a record. Every figure is either computed from a named source table or shown as unavailable / needing reconciliation; nothing is estimated.
//
// Rules that hold throughout (each has a test in scripts/tests/financialOverview.test.mjs):
//   - currencies are never added together; every total is a { currency -> amount } map
//   - demo accounts (profiles.is_demo = true, via getTestAccountIds) are excluded everywhere a row can be tied to a user or profile. getTestAccountIds swallows its own errors, so an
//     independent read of the same demo profiles is compared with it: if either cannot be read, or they disagree, the exclusion is NOT established and EVERY figure is unavailable
//   - a payout is "manually attested" only when an identifiable manual action exists in the audit history (admin_audit_log, or the ambassador action log); a missing provider id is not evidence
//   - "confirmed Ringo-collected" is only what the earnings ledgers record (they are written only after the provider confirmed the payment)
//   - a paid music order with no earnings row is "paid - collection unverified", kept OUT of every confirmed total, and the gap is reported as a reconciliation warning
//   - subscriptions, signup purchases and manually recorded payments are separate categories; none is added to another or to marketplace collections
import { getTestAccountIds } from "@/lib/adminTestAccounts";
import { COLUMNS, PAYOUT_AUDIT_ACTIONS, fetchRows, fetchRowsIn, type Fetched, type SourceStatus } from "./ledgers";
import { addMoney, mergeMoney, normalizeCurrency, toAmount, type Money } from "./money";
import { inPeriod, type FinancialPeriod } from "./period";
import { classifyPaidPayout, type PayoutEvidenceClass, type PayoutProgram } from "./payoutEvidence";

export const LANES = ["music", "shop", "church"] as const;
export type LaneKey = (typeof LANES)[number];
export const PAYOUT_PROGRAMS: PayoutProgram[] = ["music", "shop", "church", "affiliate", "ambassador"];

export type LaneTotals = Record<string, { gross: number; fee: number; net: number; count: number }>;
export type LaneFlow = { available: boolean; totals: LaneTotals; reversed: Money; reversedCount: number };
export type LaneLiability = { available: boolean; readyToRequest: Money; heldUntilAvailable: Money; inPayoutRequest: Money; owedTotal: Money; earningsMarkedPaid: Money };
export type CountAmount = { count: number; amount: Money };
export type EvidenceBuckets = Record<PayoutEvidenceClass, CountAmount>;
export type ProgramPayouts = {
  available: boolean;
  requested: CountAmount;
  processing: CountAmount;
  reconciliationRequired: CountAmount;
  paidInPeriod: EvidenceBuckets;
  paidAllTime: EvidenceBuckets;
};
export type FailureLine = { source: "shop" | "church" | "protection" | "subscriptions"; available: boolean; failed: number; expired: number; cancelled: number; paymentReview: number; pastExpiry: number; inProgress: number };
export type EarnerRow = { userId: string; name: string | null; username: string | null; category: string | null; currency: string; gross: number; fee: number; net: number; count: number; outstanding: number; lanes: LaneKey[] };

export type DemoExclusion = { established: boolean; reason: "ok" | "read_failed" | "truncated" | "mismatch" };

export type FinancialOverview = {
  generatedAt: string;
  /** When `established` is false every figure below is unavailable: demo-related records could not be ruled out. */
  demoExclusion: DemoExclusion;
  period: FinancialPeriod;
  sources: SourceStatus[];
  anyTruncated: boolean;
  marketplace: Record<LaneKey, LaneFlow>;
  liabilities: Record<LaneKey, LaneLiability>;
  protection: { available: boolean; charge: Money; release: Money; refund: Money; feeRecognized: Money; entries: number };
  music: {
    collectionUnverified: { available: boolean; withFapshiId: CountAmount; withoutFapshiId: CountAmount };
    unconfirmedAttempts: { available: boolean; count: number };
    reconciliation: {
      available: boolean;
      paidOrders: number;
      earningsRecords: number;
      difference: number;
      paidWithoutEarningsWithFapshiId: number;
      paidWithoutEarningsWithoutFapshiId: number;
      earningsWithoutPaidOrder: number;
      otherMethodPaid: number;
    };
  };
  subscriptions: {
    available: boolean;
    subscription: CountAmount;
    cardBundle: CountAmount;
    manual: CountAmount;
    manualFreePlanCount: number;
    matchedToSignupCount: number;
    unclassifiedCount: number;
    /** Successful payments with no user on them: demo exclusion cannot be applied to them, and they ARE included. */
    untiedToUserCount: number;
  };
  /** Signup requests are not linked to a user, so demo exclusion cannot be applied to them. `unattributed*` count the records (in the period / awaiting) that are included without that check. */
  signupPurchases: { available: boolean; count: number; derivedAmount: Money; unpricedCount: number; awaitingCount: number; unattributedCount: number; unattributedAwaitingCount: number };
  payouts: { programs: Record<PayoutProgram, ProgramPayouts>; total: ProgramPayouts };
  failures: FailureLine[];
  earners: EarnerRow[];
};

// ------------------------------------------------------------------------------------------------ small helpers

const emptyCA = (): CountAmount => ({ count: 0, amount: {} });
const bump = (ca: CountAmount, currency: unknown, value: unknown) => {
  ca.count += 1;
  addMoney(ca.amount, currency, value);
};
const emptyBuckets = (): EvidenceBuckets => ({ provider_verified: emptyCA(), manually_attested: emptyCA(), unverified: emptyCA() });
const emptyProgram = (available: boolean): ProgramPayouts => ({
  available,
  requested: emptyCA(),
  processing: emptyCA(),
  reconciliationRequired: emptyCA(),
  paidInPeriod: emptyBuckets(),
  paidAllTime: emptyBuckets(),
});
const sumTo2 = (a: number, b: unknown) => Math.round((a + toAmount(b)) * 100) / 100;
const addLane = (t: LaneTotals, currency: unknown, gross: unknown, fee: unknown, net: unknown) => {
  const c = normalizeCurrency(currency);
  const row = (t[c] ??= { gross: 0, fee: 0, net: 0, count: 0 });
  row.gross = sumTo2(row.gross, gross);
  row.fee = sumTo2(row.fee, fee);
  row.net = sumTo2(row.net, net);
  row.count += 1;
};

type EarningRow = { id: string; user: string; profile: string | null; gross: number; fee: number; net: number; currency: string; status: string; availableAt: string | null; createdAt: string; orderId?: string | null };

function normalizeEarnings(lane: LaneKey, rows: any[]): EarningRow[] {
  return rows.map((r) =>
    lane === "music"
      ? { id: r.id, user: r.artist_user_id, profile: null, gross: toAmount(r.gross_amount), fee: toAmount(r.platform_fee), net: toAmount(r.artist_amount), currency: normalizeCurrency(r.currency), status: r.status, availableAt: r.available_at ?? null, createdAt: r.created_at, orderId: r.order_id }
      : { id: r.id, user: r.creator_user_id, profile: r.profile_id ?? null, gross: toAmount(r.gross_amount), fee: toAmount(r.platform_fee), net: toAmount(r.net_amount), currency: normalizeCurrency(r.currency), status: r.status, availableAt: r.available_at ?? null, createdAt: r.created_at }
  );
}

const OPEN_EARNING_STATUSES = new Set(["pending", "recorded"]);

// ------------------------------------------------------------------------------------------------ the overview

export async function buildFinancialOverview(admin: any, period: FinancialPeriod, now: Date = new Date()): Promise<FinancialOverview> {
  const nowMs = now.getTime();
  const sources: SourceStatus[] = [];
  const keep = <T>(f: Fetched<T>): Fetched<T> => {
    sources.push(f.status);
    return f;
  };

  // ---- round 1: independent reads
  const [
    demoRaw,
    demoCheckF,
    ambassadorActionsF,
    musicEarnF,
    shopEarnF,
    churchEarnF,
    musicOrdersPaidF,
    musicOrdersUnpaidF,
    musicPayoutsF,
    shopPayoutsF,
    churchPayoutsF,
    affiliatePayoutsF,
    ambassadorPayoutsF,
    auditF,
    txF,
    signupPaidF,
    signupAwaitingF,
    plansF,
    addonsF,
    customerPaymentsF,
    churchGiftsF,
    protectionPaymentsF,
    productOrdersF,
    protectionLedgerF,
  ] = await Promise.all([
    getTestAccountIds(admin).then((d: any) => ({ threw: false, ...d }), () => ({ threw: true, userIds: new Set<string>(), profileIds: new Set<string>() })),
    fetchRows(admin, "profiles_demo_check", "profiles", COLUMNS.demoProfiles, (q) => q.eq("is_demo", true)),
    fetchRows(admin, "ambassador_admin_actions", "ambassador_admin_actions", COLUMNS.ambassadorActions, (q) => q.eq("action", "payout_marked_paid_manually")),
    fetchRows(admin, "music_sale_earnings", "music_sale_earnings", COLUMNS.musicEarnings),
    fetchRows(admin, "commerce_sale_earnings", "commerce_sale_earnings", COLUMNS.commerceEarnings),
    fetchRows(admin, "church_gift_earnings", "church_gift_earnings", COLUMNS.churchEarnings),
    fetchRows(admin, "music_orders_paid", "music_orders", COLUMNS.musicOrders, (q) => q.eq("payment_status", "paid")),
    fetchRows(admin, "music_orders_unpaid_attempts", "music_orders", COLUMNS.musicOrders, (q) => q.eq("payment_status", "unpaid").not("pending_fapshi_trans_id", "is", null)),
    fetchRows(admin, "music_payouts", "music_payouts", COLUMNS.musicPayouts),
    fetchRows(admin, "commerce_payouts", "commerce_payouts", COLUMNS.shopPayouts),
    fetchRows(admin, "church_payouts", "church_payouts", COLUMNS.churchPayouts),
    fetchRows(admin, "affiliate_payouts", "affiliate_payouts", COLUMNS.affiliatePayouts),
    fetchRows(admin, "ambassador_payouts", "ambassador_payouts", COLUMNS.ambassadorPayouts),
    fetchRows(admin, "admin_audit_log_payouts", "admin_audit_log", COLUMNS.audit, (q) => q.in("action", [...PAYOUT_AUDIT_ACTIONS])),
    fetchRows(admin, "payment_transactions", "payment_transactions", COLUMNS.paymentTransactions),
    fetchRows(admin, "signup_requests_paid", "signup_requests", COLUMNS.signupRequests, (q) => q.eq("customer_paid", true)),
    fetchRows(admin, "signup_requests_awaiting", "signup_requests", COLUMNS.signupRequests, (q) => q.eq("customer_paid", false).not("pending_fapshi_trans_id", "is", null)),
    fetchRows(admin, "plans", "plans", COLUMNS.plans),
    fetchRows(admin, "addons", "addons", COLUMNS.addons),
    fetchRows(admin, "customer_payments", "customer_payments", COLUMNS.customerPayments, (q) => q.in("status", ["failed", "expired", "cancelled", "initiated", "pending"])),
    fetchRows(admin, "church_gifts", "church_gifts", COLUMNS.churchGifts, (q) => q.in("status", ["failed", "expired", "cancelled", "initiated", "pending", "payment_review"])),
    fetchRows(admin, "protection_payments", "protection_payments", COLUMNS.protectionPayments, (q) => q.in("status", ["failed", "expired", "cancelled", "initiated", "pending"])),
    fetchRows(admin, "product_orders_payment_review", "product_orders", COLUMNS.productOrders, (q) => q.eq("status", "payment_review")),
    fetchRows(admin, "protection_ledger_entries", "protection_ledger_entries", COLUMNS.protectionLedger, (q) => {
      let r = q;
      if (period.start && period.endExclusive) r = r.gte("created_at", period.start).lt("created_at", period.endExclusive);
      return r;
    }),
  ]);
  for (const f of [demoCheckF, ambassadorActionsF, musicEarnF, shopEarnF, churchEarnF, musicOrdersPaidF, musicOrdersUnpaidF, musicPayoutsF, shopPayoutsF, churchPayoutsF, affiliatePayoutsF, ambassadorPayoutsF, auditF, txF, signupPaidF, signupAwaitingF, plansF, addonsF, customerPaymentsF, churchGiftsF, protectionPaymentsF, productOrdersF, protectionLedgerF]) keep(f);

  // The existing mechanism (getTestAccountIds) is what excludes demo records. It cannot report its own failure, so its answer is cross-checked against an independent read of the same
  // profiles. Anything short of an exact match means the exclusion is not established.
  const demoUsers: Set<string> = demoRaw.userIds;
  const demoProfiles: Set<string> = demoRaw.profileIds;
  const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && Array.from(a).every((x) => b.has(x));
  const checkedProfiles = new Set<string>(demoCheckF.rows.map((r: any) => r.id).filter(Boolean));
  const checkedUsers = new Set<string>(demoCheckF.rows.map((r: any) => r.user_id).filter(Boolean));
  const demoExclusion: DemoExclusion = demoRaw.threw || !demoCheckF.status.ok
    ? { established: false, reason: "read_failed" }
    : demoCheckF.status.truncated
      ? { established: false, reason: "truncated" }
      : sameSet(demoProfiles, checkedProfiles) && sameSet(demoUsers, checkedUsers)
        ? { established: true, reason: "ok" }
        : { established: false, reason: "mismatch" };
  const userOk = (id: string | null | undefined) => !id || !demoUsers.has(id);
  const profileOk = (id: string | null | undefined) => !id || !demoProfiles.has(id);

  // ---- round 2: lookups that depend on round 1
  const ledgerTxIds = protectionLedgerF.rows.map((r: any) => r.protection_transaction_id).filter(Boolean);
  const protectionTxF = keep(protectionLedgerF.status.ok ? await fetchRowsIn(admin, "protection_transactions", "protection_transactions", COLUMNS.protectionTransactions, "id", ledgerTxIds) : { rows: [], status: { id: "protection_transactions", ok: false, rows: 0, truncated: false, error: "dependency" } });

  const earnings: Record<LaneKey, EarningRow[]> = {
    music: normalizeEarnings("music", musicEarnF.rows),
    shop: normalizeEarnings("shop", shopEarnF.rows),
    church: normalizeEarnings("church", churchEarnF.rows),
  };
  const laneOk: Record<LaneKey, boolean> = { music: musicEarnF.status.ok, shop: shopEarnF.status.ok, church: churchEarnF.status.ok };
  const keepEarning = (e: EarningRow) => userOk(e.user) && profileOk(e.profile);

  // ---- marketplace flows (period) and liabilities (as of now, not period-filtered)
  const marketplace = {} as Record<LaneKey, LaneFlow>;
  const liabilities = {} as Record<LaneKey, LaneLiability>;
  const earnerMap = new Map<string, EarnerRow>();
  const earnerFor = (userId: string, currency: string, lane: LaneKey) => {
    const key = `${userId}|${currency}`;
    let row = earnerMap.get(key);
    if (!row) {
      row = { userId, name: null, username: null, category: null, currency, gross: 0, fee: 0, net: 0, count: 0, outstanding: 0, lanes: [] };
      earnerMap.set(key, row);
    }
    if (!row.lanes.includes(lane)) row.lanes.push(lane);
    return row;
  };

  for (const lane of LANES) {
    const flow: LaneFlow = { available: laneOk[lane], totals: {}, reversed: {}, reversedCount: 0 };
    const liab: LaneLiability = { available: laneOk[lane], readyToRequest: {}, heldUntilAvailable: {}, inPayoutRequest: {}, owedTotal: {}, earningsMarkedPaid: {} };
    for (const e of earnings[lane].filter(keepEarning)) {
      if (e.status === "reversed") {
        if (inPeriod(e.createdAt, period)) {
          addMoney(flow.reversed, e.currency, e.gross);
          flow.reversedCount += 1;
        }
        continue;
      }
      if (inPeriod(e.createdAt, period)) {
        addLane(flow.totals, e.currency, e.gross, e.fee, e.net);
        const r = earnerFor(e.user, e.currency, lane);
        r.gross = sumTo2(r.gross, e.gross);
        r.fee = sumTo2(r.fee, e.fee);
        r.net = sumTo2(r.net, e.net);
        r.count += 1;
      }
      if (OPEN_EARNING_STATUSES.has(e.status)) {
        const held = e.availableAt ? new Date(e.availableAt).getTime() > nowMs : false;
        addMoney(held ? liab.heldUntilAvailable : liab.readyToRequest, e.currency, e.net);
        addMoney(liab.owedTotal, e.currency, e.net);
        earnerFor(e.user, e.currency, lane).outstanding = sumTo2(earnerFor(e.user, e.currency, lane).outstanding, e.net);
      } else if (e.status === "requested") {
        addMoney(liab.inPayoutRequest, e.currency, e.net);
        addMoney(liab.owedTotal, e.currency, e.net);
        earnerFor(e.user, e.currency, lane).outstanding = sumTo2(earnerFor(e.user, e.currency, lane).outstanding, e.net);
      } else if (e.status === "paid") {
        addMoney(liab.earningsMarkedPaid, e.currency, e.net);
      }
    }
    marketplace[lane] = flow;
    liabilities[lane] = liab;
  }

  // ---- protection ledger (informational: raw sums of the escrow ledger, never folded into marketplace totals)
  const protectionTxOk = protectionTxF.status.ok;
  const protectionProfileByTx = new Map<string, string>(protectionTxF.rows.map((r: any) => [r.id, r.profile_id]));
  const protection: FinancialOverview["protection"] = { available: protectionLedgerF.status.ok && protectionTxOk, charge: {}, release: {}, refund: {}, feeRecognized: {}, entries: 0 };
  if (protection.available) {
    for (const r of protectionLedgerF.rows) {
      if (!profileOk(protectionProfileByTx.get(r.protection_transaction_id))) continue;
      const bucket = r.event_type === "charge" ? protection.charge : r.event_type === "release" ? protection.release : r.event_type === "refund" ? protection.refund : r.event_type === "fee_recognized" ? protection.feeRecognized : null;
      if (!bucket) continue;
      addMoney(bucket, r.currency, r.amount);
      protection.entries += 1;
    }
  }

  // ---- music: collection unverified + reconciliation
  const earningOrderIds = new Set<string>(earnings.music.map((e) => e.orderId).filter(Boolean) as string[]);
  const musicProfileIds = Array.from(new Set(musicOrdersPaidF.rows.map((o: any) => o.profile_id).filter(Boolean)));
  const earnerUserIds = Array.from(new Set(Array.from(earnerMap.values()).map((r) => r.userId)));
  const [orderProfilesF, userProfilesF] = await Promise.all([
    musicOrdersPaidF.status.ok ? fetchRowsIn(admin, "profiles_for_music_orders", "profiles", COLUMNS.profiles, "id", musicProfileIds) : Promise.resolve({ rows: [], status: { id: "profiles_for_music_orders", ok: false, rows: 0, truncated: false, error: "dependency" } as SourceStatus }),
    fetchRowsIn(admin, "profiles_for_earners", "profiles", COLUMNS.profiles, "user_id", earnerUserIds),
  ]);
  keep(orderProfilesF);
  keep(userProfilesF);
  const profileById = new Map<string, any>(orderProfilesF.rows.map((p: any) => [p.id, p]));

  const musicCU = {
    available: musicOrdersPaidF.status.ok && musicEarnF.status.ok && orderProfilesF.status.ok,
    withFapshiId: emptyCA(),
    withoutFapshiId: emptyCA(),
  };
  const recon = { available: musicCU.available, paidOrders: 0, earningsRecords: 0, difference: 0, paidWithoutEarningsWithFapshiId: 0, paidWithoutEarningsWithoutFapshiId: 0, earningsWithoutPaidOrder: 0, otherMethodPaid: 0 };
  if (musicCU.available) {
    const paidIds = new Set<string>();
    for (const o of musicOrdersPaidF.rows) {
      if (!profileOk(o.profile_id)) continue;
      if (o.payment_method !== "mobile_money") {
        recon.otherMethodPaid += 1;
        continue;
      }
      recon.paidOrders += 1;
      paidIds.add(o.id);
      if (earningOrderIds.has(o.id)) continue;
      const hasId = !!o.pending_fapshi_trans_id;
      if (hasId) recon.paidWithoutEarningsWithFapshiId += 1;
      else recon.paidWithoutEarningsWithoutFapshiId += 1;
      if (inPeriod(o.created_at, period)) bump(hasId ? musicCU.withFapshiId : musicCU.withoutFapshiId, profileById.get(o.profile_id)?.currency, o.total);
    }
    const countedEarnings = earnings.music.filter((e) => userOk(e.user));
    recon.earningsRecords = countedEarnings.length;
    recon.earningsWithoutPaidOrder = countedEarnings.filter((e) => e.orderId && !paidIds.has(e.orderId)).length;
    recon.difference = recon.paidOrders - recon.earningsRecords;
  }
  const unconfirmed = { available: musicOrdersUnpaidF.status.ok, count: 0 };
  if (unconfirmed.available) unconfirmed.count = musicOrdersUnpaidF.rows.filter((o: any) => profileOk(o.profile_id) && inPeriod(o.created_at, period)).length;

  // ---- earners: names from profiles
  const profileByUser = new Map<string, any>();
  for (const p of userProfilesF.rows) if (p.user_id && !profileByUser.has(p.user_id)) profileByUser.set(p.user_id, p);
  const earners = Array.from(earnerMap.values())
    .map((r) => {
      const p = profileByUser.get(r.userId);
      return { ...r, name: p?.name ?? null, username: p?.username ?? null, category: p?.category ?? null };
    })
    .filter((r) => r.net !== 0 || r.outstanding !== 0 || r.count > 0)
    .sort((a, b) => b.net - a.net)
    .slice(0, 500);

  // ---- signup purchases, subscriptions, manual (separate categories)
  const planById = new Map<string, any>(plansF.rows.map((p: any) => [p.id, p]));
  const addonById = new Map<string, any>(addonsF.rows.map((a: any) => [a.id, a]));
  const signup: FinancialOverview["signupPurchases"] = { available: signupPaidF.status.ok && plansF.status.ok && addonsF.status.ok, count: 0, derivedAmount: {}, unpricedCount: 0, awaitingCount: 0, unattributedCount: 0, unattributedAwaitingCount: 0 };
  const signupTransIds = new Set<string>();
  if (signupPaidF.status.ok) {
    for (const s of signupPaidF.rows) {
      if (s.pending_fapshi_trans_id) signupTransIds.add(s.pending_fapshi_trans_id);
      if (!inPeriod(s.created_at, period)) continue;
      signup.count += 1;
      signup.unattributedCount += 1;
      if (!signup.available) continue;
      // Same formula as computeSignupAmount in signupPayment.ts, applied to today's prices: a DERIVED amount, never the amount Fapshi reported.
      let amount = 0;
      let priced = true;
      if (s.requested_plan_id) {
        const plan = planById.get(s.requested_plan_id);
        if (!plan) priced = false;
        else amount += toAmount(s.requested_interval === "yearly" ? plan.price_xaf_yearly : plan.price_xaf);
      }
      for (const addonId of s.requested_addon_ids || []) {
        const addon = addonById.get(addonId);
        if (!addon) priced = false;
        else amount += toAmount(addon.price_xaf);
      }
      if (priced && amount > 0) addMoney(signup.derivedAmount, "XAF", Math.round(amount));
      else signup.unpricedCount += 1;
    }
  }
  if (signupAwaitingF.status.ok) {
    signup.awaitingCount = signupAwaitingF.rows.length;
    signup.unattributedAwaitingCount = signupAwaitingF.rows.length;
  }

  const subs: FinancialOverview["subscriptions"] = { available: txF.status.ok && signupPaidF.status.ok, subscription: emptyCA(), cardBundle: emptyCA(), manual: emptyCA(), manualFreePlanCount: 0, matchedToSignupCount: 0, unclassifiedCount: 0, untiedToUserCount: 0 };
  const isAttemptPlaceholder = (id: unknown) => typeof id === "string" && id.startsWith("attempt-");
  const txFailures: FailureLine = { source: "subscriptions", available: txF.status.ok, failed: 0, expired: 0, cancelled: 0, paymentReview: 0, pastExpiry: 0, inProgress: 0 };
  if (txF.status.ok) {
    for (const t of txF.rows) {
      if (!userOk(t.user_id)) continue;
      if (!t.user_id && t.status === "success" && inPeriod(t.updated_at || t.created_at, period)) subs.untiedToUserCount += 1;
      const when = t.status === "success" ? t.updated_at || t.created_at : t.created_at;
      if (t.status === "success") {
        if (!inPeriod(when, period)) continue;
        if (t.provider === "manual") {
          bump(subs.manual, t.currency, t.amount);
          if (String(t.plan_name).toLowerCase() === "free") subs.manualFreePlanCount += 1;
        } else if (t.provider_transaction_id && signupTransIds.has(t.provider_transaction_id)) {
          subs.matchedToSignupCount += 1; // counted once, under signup purchases
        } else if (String(t.plan_name || "").startsWith("card_bundle:")) {
          bump(subs.cardBundle, t.currency, t.amount);
        } else if (t.provider === "fapshi" || t.provider === "stripe") {
          if (String(t.plan_name).toLowerCase() === "free") subs.unclassifiedCount += 1; // a positive "free" row that matches no signup request: reported, not guessed
          else bump(subs.subscription, t.currency, t.amount);
        } else subs.unclassifiedCount += 1;
      } else if (t.status === "failed") {
        // A "failed" row that never held a provider transaction id (an attempt Fapshi refused at the start, or the loser of two simultaneous requests) is not a payment failure: nothing was charged.
        if (inPeriod(when, period) && !isAttemptPlaceholder(t.provider_transaction_id)) txFailures.failed += 1;
      } else if (t.status === "pending") {
        // A pending row still holding the placeholder never received its transaction id: it may have been paid, so it is awaiting verification, not simply in progress.
        if (isAttemptPlaceholder(t.provider_transaction_id)) txFailures.paymentReview += 1;
        else txFailures.inProgress += 1;
      }
    }
  }

  // ---- failures and awaiting verification (counts only; no reason is read or inferred in Phase 1)
  const failureFrom = (source: FailureLine["source"], f: Fetched, profileKey = "profile_id"): FailureLine => {
    const line: FailureLine = { source, available: f.status.ok, failed: 0, expired: 0, cancelled: 0, paymentReview: 0, pastExpiry: 0, inProgress: 0 };
    for (const r of f.rows) {
      if (!profileOk(r[profileKey])) continue;
      // An attempt whose provider answer never arrived (UNCERTAIN) may still have been paid: it is "awaiting verification", never a failure, never merely "in progress".
      if (r.provider_status === "UNCERTAIN" && r.status !== "succeeded") {
        line.paymentReview += 1;
        continue;
      }
      if (r.status === "failed" || r.status === "expired" || r.status === "cancelled") {
        if (inPeriod(r.created_at, period)) line[r.status as "failed" | "expired" | "cancelled"] += 1;
      } else if (r.status === "payment_review") line.paymentReview += 1;
      else if (r.status === "initiated" || r.status === "pending") {
        if (r.expires_at && new Date(r.expires_at).getTime() < nowMs) line.pastExpiry += 1;
        else line.inProgress += 1;
      }
    }
    return line;
  };
  const shopLine = failureFrom("shop", customerPaymentsF);
  const reviewOrders = productOrdersF.rows.filter((r: any) => profileOk(r.profile_id)).length;
  if (productOrdersF.status.ok) shopLine.paymentReview += reviewOrders;
  shopLine.available = customerPaymentsF.status.ok && productOrdersF.status.ok;
  const failures: FailureLine[] = [shopLine, failureFrom("church", churchGiftsF), failureFrom("protection", protectionPaymentsF), txFailures];

  // ---- payouts (all five programs): requested / processing / paid, paid split by evidence
  // Identifiable manual administrative actions only. An unreadable audit history yields no manual evidence at all (so those payouts are Unverified, never guessed).
  const manualPaid = new Set<string>();
  if (auditF.status.ok) {
    for (const a of auditF.rows) {
      if (a.details && a.details.resolution === "paid" && typeof a.details.payoutId === "string") manualPaid.add(a.details.payoutId);
    }
  }
  if (ambassadorActionsF.status.ok) {
    for (const a of ambassadorActionsF.rows) if (a.target_table === "ambassador_payouts" && typeof a.target_id === "string") manualPaid.add(a.target_id);
  }
  const programRows: Record<PayoutProgram, { f: Fetched; user: string }> = {
    music: { f: musicPayoutsF, user: "artist_user_id" },
    shop: { f: shopPayoutsF, user: "creator_user_id" },
    church: { f: churchPayoutsF, user: "creator_user_id" },
    affiliate: { f: affiliatePayoutsF, user: "affiliate_user_id" },
    ambassador: { f: ambassadorPayoutsF, user: "recipient_user_id" },
  };
  const programs = {} as Record<PayoutProgram, ProgramPayouts>;
  const total = emptyProgram(true);
  for (const program of PAYOUT_PROGRAMS) {
    const { f, user } = programRows[program];
    const out = emptyProgram(f.status.ok);
    if (f.status.ok) {
      for (const p of f.rows) {
        if (!userOk(p[user])) continue;
        const amount = toAmount(p.amount);
        if (p.status === "requested") bump(out.requested, p.currency, amount);
        else if (p.status === "processing") bump(out.processing, p.currency, amount);
        else if (p.status === "reconciliation_required") bump(out.reconciliationRequired, p.currency, amount);
        else if (p.status === "paid") {
          const { evidence } = classifyPaidPayout({ program, id: p.id, amount, currency: p.currency, fapshiTransId: p.fapshi_trans_id || null, manualAuditRecordFound: manualPaid.has(p.id) });
          bump(out.paidAllTime[evidence], p.currency, amount);
          if (inPeriod(p.processed_at || p.requested_at, period)) bump(out.paidInPeriod[evidence], p.currency, amount);
        }
      }
    } else total.available = false;
    programs[program] = out;
    for (const k of ["requested", "processing", "reconciliationRequired"] as const) {
      total[k].count += out[k].count;
      mergeMoney(total[k].amount, out[k].amount);
    }
    for (const scope of ["paidInPeriod", "paidAllTime"] as const)
      for (const ev of ["provider_verified", "manually_attested", "unverified"] as const) {
        total[scope][ev].count += out[scope][ev].count;
        mergeMoney(total[scope][ev].amount, out[scope][ev].amount);
      }
  }

  const overview: FinancialOverview = {
    generatedAt: now.toISOString(),
    demoExclusion,
    period,
    sources,
    anyTruncated: sources.some((s) => s.truncated),
    marketplace,
    liabilities,
    protection,
    music: { collectionUnverified: musicCU, unconfirmedAttempts: unconfirmed, reconciliation: recon },
    subscriptions: subs,
    signupPurchases: signup,
    payouts: { programs, total },
    failures,
    earners,
  };
  // Demo-related records could not be ruled out: show NOTHING as a figure. Never silently include potentially demo-related records.
  return demoExclusion.established ? overview : withoutFigures(overview);
}

/** The same overview with every figure removed and every section unavailable. Only the period, the source statuses and the demo-exclusion verdict survive. */
export function withoutFigures(o: FinancialOverview): FinancialOverview {
  const flow = (): LaneFlow => ({ available: false, totals: {}, reversed: {}, reversedCount: 0 });
  const liab = (): LaneLiability => ({ available: false, readyToRequest: {}, heldUntilAvailable: {}, inPayoutRequest: {}, owedTotal: {}, earningsMarkedPaid: {} });
  const payouts = {} as Record<PayoutProgram, ProgramPayouts>;
  for (const program of PAYOUT_PROGRAMS) payouts[program] = emptyProgram(false);
  return {
    generatedAt: o.generatedAt,
    demoExclusion: o.demoExclusion,
    period: o.period,
    sources: o.sources,
    anyTruncated: o.anyTruncated,
    marketplace: { music: flow(), shop: flow(), church: flow() },
    liabilities: { music: liab(), shop: liab(), church: liab() },
    protection: { available: false, charge: {}, release: {}, refund: {}, feeRecognized: {}, entries: 0 },
    music: {
      collectionUnverified: { available: false, withFapshiId: emptyCA(), withoutFapshiId: emptyCA() },
      unconfirmedAttempts: { available: false, count: 0 },
      reconciliation: { available: false, paidOrders: 0, earningsRecords: 0, difference: 0, paidWithoutEarningsWithFapshiId: 0, paidWithoutEarningsWithoutFapshiId: 0, earningsWithoutPaidOrder: 0, otherMethodPaid: 0 },
    },
    subscriptions: { available: false, subscription: emptyCA(), cardBundle: emptyCA(), manual: emptyCA(), manualFreePlanCount: 0, matchedToSignupCount: 0, unclassifiedCount: 0, untiedToUserCount: 0 },
    signupPurchases: { available: false, count: 0, derivedAmount: {}, unpricedCount: 0, awaitingCount: 0, unattributedCount: 0, unattributedAwaitingCount: 0 },
    payouts: { programs: payouts, total: emptyProgram(false) },
    failures: o.failures.map((l) => ({ source: l.source, available: false, failed: 0, expired: 0, cancelled: 0, paymentReview: 0, pastExpiry: 0, inProgress: 0 })),
    earners: [],
  };
}

// ------------------------------------------------------------------------------------------------ earners table (pure)

export const EARNER_SORTS = ["net", "gross", "outstanding", "count"] as const;
export type EarnerSort = (typeof EARNER_SORTS)[number];
export const EARNERS_PAGE_SIZE = 25;

/** One currency at a time: earners are ranked within a currency, never across currencies. */
export function rankEarners(rows: EarnerRow[], opts: { currency: string; sort: EarnerSort; page: number }): { rows: EarnerRow[]; total: number; page: number; pages: number } {
  const key = opts.sort === "gross" ? "gross" : opts.sort === "outstanding" ? "outstanding" : opts.sort === "count" ? "count" : "net";
  const sorted = rows.filter((r) => r.currency === opts.currency).sort((a, b) => (b[key] as number) - (a[key] as number) || a.userId.localeCompare(b.userId));
  const pages = Math.max(1, Math.ceil(sorted.length / EARNERS_PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(opts.page) || 1), pages);
  return { rows: sorted.slice((page - 1) * EARNERS_PAGE_SIZE, page * EARNERS_PAGE_SIZE), total: sorted.length, page, pages };
}
