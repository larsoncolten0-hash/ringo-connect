import { createClient, createAdminClient } from "@/lib/supabase/server";
import { startPlanPayment, type PlanPayResult } from "@/lib/billing/fapshiPlanPayment";
import { buildPlanPayDeps } from "@/lib/billing/fapshiPlanPaymentStore";
import { NextResponse } from "next/server";

// A payment request may wait on Fapshi (its own timeout is 20 s) after several database reads. An explicit limit stops the host's default from cutting it short,
// which the customer would see as an unexplained failure while a prompt may already be on their phone. Same value as the signup pay route. Nothing about the request itself changes.
export const maxDuration = 30;

// Mirrors /api/billing/fapshi/initiate exactly (same Mobile Money direct-pay
// pattern, same payment_transactions bookkeeping) — the one difference is
// `plan_name`, which uses the "card_bundle:<plan>:<days>" sentinel
// applySuccessfulPayment() (src/lib/applyPayment.ts) recognizes, instead of
// a real plans.name. Existing-user purchase path for the two Card +
// Subscription bundles (src/app/dashboard/ringo-card) — the get-started
// path for a brand-new signup goes through the addon/admin-approval flow
// instead (see /api/admin/requests/[id]/approve).
export async function POST(request: Request) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const { addonId, phone, medium } = await request.json();
  if (!addonId) return NextResponse.json({ error: "Missing addonId" }, { status: 400 });
  if (!phone || !["mobile money", "orange money"].includes(medium)) {
    return NextResponse.json({ error: "Phone number and mobile money provider are required" }, { status: 400 });
  }

  const admin = createAdminClient();

  // Only a real, active bundle addon can be bought this way — never a
  // plain addon (no grants_plan_name at all, e.g. the standalone Ringo
  // Card) and never an inactive one.
  const { data: addon } = await admin
    .from("addons")
    .select("id, name, price_xaf, grants_plan_name, grants_plan_duration_days")
    .eq("id", addonId)
    .eq("active", true)
    .not("grants_plan_name", "is", null)
    .maybeSingle();
  if (!addon) return NextResponse.json({ error: "This bundle isn't available." }, { status: 404 });

  // The payment itself is started by startPlanPayment (src/lib/billing/fapshiPlanPayment.ts): an open attempt is resumed instead of repeated, the attempt is recorded before Fapshi is asked,
  // an uncertain outcome is never reported as a failure, and provider text never reaches the browser. The Fapshi call and its arguments (including the externalId) are exactly what this route always sent.
  const outcome = await startPlanPayment(buildPlanPayDeps(admin), {
    userId: user.id,
    planName: `card_bundle:${addon.grants_plan_name}:${addon.grants_plan_duration_days}`,
    interval: "monthly",
    amount: Number(addon.price_xaf),
    directPay: {
      amount: Number(addon.price_xaf),
      phone,
      medium,
      userId: user.id,
      externalId: `${user.id}_cardbundle_${addon.id}_${Date.now()}`,
      message: `Ringo Connect — ${addon.name}`,
    },
  }).catch((): PlanPayResult => ({ status: 503, body: { code: "temporarily_unavailable", error: "Payment could not be started right now. Please try again in a moment." } }));
  return NextResponse.json(outcome.body, { status: outcome.status, headers: { "Cache-Control": "private, no-store" } });
}
