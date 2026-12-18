import crypto from "crypto";
import { NextResponse } from "next/server";
import { reconcileProtectionPayments } from "@/lib/protection/reconcile";
import { buildProtectionCheckoutDeps } from "@/lib/protection/checkoutHttp";

// Reconciliation sweep for Protection payments: discovers a Fapshi payment that succeeded while the
// customer was no longer watching (closed the tab) and settles it through the SAME idempotent path
// the customer's own polling uses. Safe to run repeatedly and alongside customer polling. Bounded per
// run (see RECONCILE_* constants). Scheduled once a day in vercel.json.
//
// Protected like the other cron routes (`Authorization: Bearer ${CRON_SECRET}`), but stricter: an unset
// CRON_SECRET rejects everything (never matches a literal "Bearer undefined") and the comparison is
// constant-time. Responses carry counts only — no ids, phone numbers, amounts or error text.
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
    const summary = await reconcileProtectionPayments(buildProtectionCheckoutDeps());
    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    console.error("[protection-checkout] reconcile failed:", (err as Error)?.message || err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
