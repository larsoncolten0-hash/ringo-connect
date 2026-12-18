import { createClient, createAdminClient } from "@/lib/supabase/server";
import { startPlanPayment, type PlanPayResult } from "@/lib/billing/fapshiPlanPayment";
import { buildPlanPayDeps } from "@/lib/billing/fapshiPlanPaymentStore";
import { getPlatformSettings } from "@/lib/platformSettings";
import { isPaidPlan } from "@/lib/pricing";
import { NextResponse } from "next/server";

// A payment request may wait on Fapshi (its own timeout is 20 s) after several database reads. An explicit limit stops the host's default from cutting it short,
// which the customer would see as an unexplained failure while a prompt may already be on their phone. Same value as the signup pay route. Nothing about the request itself changes.
export const maxDuration = 30;

export async function POST(request: Request) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const { planName, phone, medium, interval = "monthly" } = await request.json();

  if (!isPaidPlan(planName)) {
    return NextResponse.json({ error: "Unknown plan" }, { status: 400 });
  }
  if (!phone || !["mobile money", "orange money"].includes(medium)) {
    return NextResponse.json({ error: "Phone number and mobile money provider are required" }, { status: 400 });
  }
  if (interval !== "monthly" && interval !== "yearly") {
    return NextResponse.json({ error: "Invalid billing interval" }, { status: 400 });
  }

  const settings = await getPlatformSettings();
  if (!settings.fapshiEnabled) {
    return NextResponse.json({ error: "Mobile Money payments are currently unavailable." }, { status: 503 });
  }

  const admin = createAdminClient();

  // Price is read from the plans table (admin-editable), not a hardcoded
  // file — this is what makes "manage plans" from the admin UI actually
  // affect what people are charged. Column depends on the chosen interval.
  const { data: plan } = await admin
    .from("plans")
    .select("price_xaf, price_xaf_yearly")
    .eq("name", planName)
    .single();
  if (!plan) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
  const amount = Number(interval === "yearly" ? plan.price_xaf_yearly : plan.price_xaf);

  // The payment itself is started by startPlanPayment (src/lib/billing/fapshiPlanPayment.ts): an open attempt is resumed instead of repeated, the attempt is recorded before Fapshi is asked,
  // an uncertain outcome is never reported as a failure, and provider text never reaches the browser. The Fapshi call and its arguments (including the externalId) are exactly what this route always sent.
  const outcome = await startPlanPayment(buildPlanPayDeps(admin), {
    userId: user.id,
    planName: planName,
    interval: interval,
    amount: amount,
    directPay: {
      amount: amount,
      phone,
      medium,
      userId: user.id,
      externalId: `${user.id}_${planName}_${interval}`,
      message: `Ringo Connect — ${planName} plan (${interval})`,
    },
  }).catch((): PlanPayResult => ({ status: 503, body: { code: "temporarily_unavailable", error: "Payment could not be started right now. Please try again in a moment." } }));
  return NextResponse.json(outcome.body, { status: outcome.status, headers: { "Cache-Control": "private, no-store" } });
}
