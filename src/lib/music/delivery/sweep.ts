import { createAdminClient } from "@/lib/supabase/server";
import { checkAndConfirmFapshiOrder } from "@/lib/musicOrderPayment";
import { buildDeliveryDeps } from "./deps";
import { buildMusicRecoveryDeps, hasLostReferenceShape, recoverMusicReference } from "../pay/recover";
import { recoverPaidWithoutDelivery, retryDelivery, type DeliveryDeps } from "./engine";

// The safety net behind every music purchase: finds a paid-but-undelivered song wherever it got stuck and pushes it on.
// Run by the daily cron (src/app/api/cron/music-delivery-retry) and, in a smaller form, opportunistically from the
// order polls (hooks.ts). Everything here goes through the existing, idempotent paths — it creates no order, payment,
// earnings row or second email on its own, and every send still passes the same atomic claim.
//
//   1. confirmPendingPayments — the fan approved the Mobile Money prompt and closed the page, so nothing was left
//      polling Fapshi and the order stayed 'unpaid' although the money moved. Re-asks Fapshi through
//      checkAndConfirmFapshiOrder, the SAME function the fan's own polls use (it verifies THIS order's transaction
//      for THIS amount, marks it paid once, creates the earnings row once, sends the receipt and starts delivery).
//   2. recoverPaidWithoutDelivery — paid orders with no delivery row at all.
//   3. retry due — failed / interrupted / unactivated deliveries.

export type SweepSummary = Record<string, number>;

const PENDING_CANDIDATES = 100; // how many unpaid orders one run looks at before choosing which to re-check
const PENDING_WINDOW_DAYS = 3; // a Mobile Money prompt that nobody approved is long expired after this
const bump = (c: SweepSummary, k: string, n = 1) => (c[k] = (c[k] || 0) + n);

export async function confirmPendingPayments(
  admin: ReturnType<typeof createAdminClient>,
  limit: number,
  timeBudgetMs: number,
  confirm: (admin: ReturnType<typeof createAdminClient>, order: any) => Promise<string | null> = checkAndConfirmFapshiOrder as any,
  random: () => number = Math.random
): Promise<SweepSummary> {
  const counts: SweepSummary = {};
  const since = new Date(Date.now() - PENDING_WINDOW_DAYS * 86_400_000).toISOString();
  const { data, error } = await admin
    .from("music_orders")
    .select("id, total, pending_fapshi_trans_id, payment_status, payment_method, profiles(id, user_id, currency), music_order_items(item_type)")
    .eq("payment_method", "mobile_money")
    .not("pending_fapshi_trans_id", "is", null)
    .or("payment_status.is.null,payment_status.neq.paid")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(PENDING_CANDIDATES);
  if (error) {
    console.error("music delivery sweep: pending payments query failed:", error.message);
    return counts;
  }
  // Only orders that contain a song or a release: this sweep exists for the purchased-music pipeline.
  const eligible = (data || []).filter((o: any) => (o.music_order_items || []).some((i: any) => i.item_type === "song" || i.item_type === "release"));
  // Orders Fapshi keeps answering "not paid" (an abandoned prompt, a declined or expired payment) stay in this list for the
  // whole window. Always taking the newest few would let them crowd out a genuinely paid order further down, so each run
  // starts at a different point in the list and wraps around: every candidate is reached within a few runs.
  const start = eligible.length ? Math.min(eligible.length - 1, Math.floor(random() * eligible.length)) : 0;
  const orders = [...eligible.slice(start), ...eligible.slice(0, start)];
  const started = Date.now();
  let checked = 0;
  for (const order of orders) {
    if (checked >= limit || Date.now() - started > timeBudgetMs) break;
    checked += 1;
    try {
      const status = await confirm(admin, order);
      bump(counts, `payment_${String(status || "unknown").toLowerCase()}`);
    } catch (err) {
      console.error(`music delivery sweep: payment check failed for order ${order.id}:`, (err as Error)?.message || err);
      bump(counts, "payment_error");
    }
  }
  // Eligible orders this run did not get to (limit or time budget) are reported, never silently dropped.
  if (orders.length > checked) bump(counts, "payment_unchecked", orders.length - checked);
  return counts;
}

/** Orders whose payment request may have been accepted by Fapshi without the reference ever being stored (an uncertain start). Looks them up (read-only), attaches an unambiguous
 *  reference, and leaves the verification to confirmPendingPayments (the SAME verified path). Bounded; nothing is marked paid here. */
export async function recoverLostReferences(admin: ReturnType<typeof createAdminClient>, limit: number, timeBudgetMs: number): Promise<SweepSummary> {
  const counts: SweepSummary = {};
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const { data, error } = await admin
    .from("music_orders")
    .select("id, total, payment_method, payment_status, pending_fapshi_trans_id, created_at, updated_at")
    .eq("payment_method", "mobile_money")
    .is("pending_fapshi_trans_id", null)
    .or("payment_status.is.null,payment_status.neq.paid")
    .gte("updated_at", since)
    .order("updated_at", { ascending: false })
    .limit(100);
  if (error) {
    console.error("music delivery sweep: lost-reference query failed:", error.message);
    return counts;
  }
  const started = Date.now();
  const deps = buildMusicRecoveryDeps(admin);
  let looked = 0;
  for (const o of (data || []) as any[]) {
    if (looked >= limit || Date.now() - started > timeBudgetMs) break;
    if (!hasLostReferenceShape(o, Date.now())) continue;
    looked++;
    const r = await recoverMusicReference(deps, o).catch(() => "nothing" as const);
    bump(counts, `lost_reference_${r}`);
  }
  return counts;
}

export async function retryDueDeliveries(deps: DeliveryDeps, limit: number, timeBudgetMs: number): Promise<SweepSummary> {
  const counts: SweepSummary = {};
  const orderIds = await deps.store.listDue(limit);
  bump(counts, "considered", orderIds.length);
  const started = Date.now();
  for (const id of orderIds) {
    if (Date.now() - started > timeBudgetMs) break;
    const outcome = await retryDelivery(deps, id).catch(() => "failed" as const);
    bump(counts, outcome);
  }
  return counts;
}

export async function runDeliverySweep(opts: { timeBudgetMs?: number } = {}): Promise<SweepSummary> {
  const admin = createAdminClient();
  const deps = buildDeliveryDeps(admin);
  const budget = opts.timeBudgetMs ?? 50_000;
  const started = Date.now();
  const left = () => Math.max(0, budget - (Date.now() - started));

  const summary: SweepSummary = {};
  const merge = (part: SweepSummary) => Object.entries(part).forEach(([k, v]) => bump(summary, k, v));
  merge(await recoverLostReferences(admin, 10, Math.floor(left() * 0.2)));
  merge(await confirmPendingPayments(admin, 20, Math.floor(left() * 0.4)));
  merge(await recoverPaidWithoutDelivery(deps, 10, Math.floor(left() * 0.5)));
  merge(await retryDueDeliveries(deps, 20, left()));
  return summary;
}

// Cheap version for the order polls: at most one small pass per minute per server instance, due deliveries only.
let lastOpportunisticRun = 0;
export async function opportunisticRetryPass(now: number = Date.now()): Promise<void> {
  if (now - lastOpportunisticRun < 60_000) return;
  lastOpportunisticRun = now;
  try {
    await retryDueDeliveries(buildDeliveryDeps(), 2, 15_000);
  } catch (err) {
    console.error("music delivery opportunistic pass failed:", (err as Error)?.message || err);
  }
}
