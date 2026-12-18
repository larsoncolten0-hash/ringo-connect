import crypto from "crypto";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { fapshiGetStatus } from "@/lib/fapshi";
import { applySuccessfulPayment, markFailedPayment } from "@/lib/applyPayment";
import { reconcilePlanPayments } from "@/lib/billing/reconcilePlanPayments";
import { fapshiAttemptLookup } from "@/lib/fapshiRecovery";
import { recordAttemptFromLog } from "@/lib/paymentAttempts";

// Safety net for subscription, Card + Subscription bundle and Association payments: finds a payment that succeeded at Fapshi while nothing was watching and applies it through the
// SAME idempotent path the customer's own poll uses (src/lib/billing/reconcilePlanPayments.ts). Safe to run repeatedly and alongside polling and the webhook. Bounded per run.
// Scheduled once a day in vercel.json, like the other reconciliation sweeps.
//
// Protected like the other cron routes (`Authorization: Bearer ${CRON_SECRET}`), but stricter: an unset CRON_SECRET rejects everything (never matches a literal "Bearer undefined") and the
// comparison is constant-time. Responses carry counts only: no ids, phone numbers, amounts or error text.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorised(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

export async function GET(request: Request) {
  if (!authorised(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const admin = createAdminClient();
    const summary = await reconcilePlanPayments({
      async listPending({ sinceIso, limit }) {
        const { data, error } = await admin
          .from("payment_transactions")
          .select("id, user_id, provider_transaction_id, amount, created_at")
          .eq("provider", "fapshi")
          .eq("status", "pending")
          .not("provider_transaction_id", "is", null)
          .gte("created_at", sinceIso)
          .order("created_at", { ascending: false })
          .limit(limit);
        if (error) return null;
        return (data ?? []) as any[];
      },
      findAttempt: (q) => fapshiAttemptLookup(q),
      async attach({ rowId, placeholder, transId }) {
        // Only while the row still holds that placeholder and is pending: never over a real id, never over a settled row.
        const { data, error } = await admin
          .from("payment_transactions")
          .update({ provider_transaction_id: transId, updated_at: new Date().toISOString() })
          .eq("id", rowId)
          .eq("provider_transaction_id", placeholder)
          .eq("status", "pending")
          .select("id");
        const stored = !error && (data?.length ?? 0) > 0;
        if (stored) recordAttemptFromLog("plan_pay_reference_recovered", { rowId, transId });
        return stored;
      },
      // A pure read, bounded so that a slow Fapshi cannot use up the run: one quick attempt, no retries (the next run asks again).
      getStatus: (transId) => fapshiGetStatus(transId, { timeoutMs: 5000, retryDelaysMs: [] }),
      apply: (transId) => applySuccessfulPayment({ provider: "fapshi", providerTransactionId: transId }),
      markFailed: (transId) => markFailedPayment("fapshi", transId),
      now: () => Date.now(),
    });
    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    console.error("[plan-payments] reconcile failed:", (err as Error)?.message || err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
