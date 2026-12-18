import { assertAdmin } from "@/lib/assertAdmin";
import { createAdminClient } from "@/lib/supabase/server";
import { fapshiDirectPay } from "@/lib/fapshi";
import { getPlatformSettings } from "@/lib/platformSettings";
import { recordAudit } from "@/lib/adminAudit";
import { NextResponse } from "next/server";

// A payment request may wait on Fapshi (its own timeout is 20 s) after several database reads. An explicit limit stops the host's default from cutting it short,
// which the customer would see as an unexplained failure while a prompt may already be on their phone. Same value as the signup pay route. Nothing about the request itself changes.
export const maxDuration = 30;

// Admin-only, deliberately not assertCanApproveRequests — a super
// creator only ever reviews /get-started-affiliate requests, where
// paying online is mandatory before the request exists at all, so
// there's nothing left for them to charge. The review UI never renders
// a "Charge now" option for them (see RequestReview's canCharge prop);
// this route being admin-only backs that up server-side, so it can't be
// hit directly to charge — or double-charge — a customer either.
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const admin = await assertAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { phone, medium, planId, billingInterval } = await request.json().catch(() => ({}));
  if (!phone || !["mobile money", "orange money"].includes(medium) || !planId) {
    return NextResponse.json({ error: "Phone, medium, and plan are required." }, { status: 400 });
  }

  const settings = await getPlatformSettings();
  if (!settings.fapshiEnabled) {
    return NextResponse.json({ error: "Mobile Money payments are currently unavailable." }, { status: 503 });
  }

  const adminClient = createAdminClient();

  const { data: signupRequest } = await adminClient
    .from("signup_requests")
    .select("id, status, full_name, requested_addon_ids")
    .eq("id", params.id)
    .single();

  if (!signupRequest || signupRequest.status !== "pending") {
    return NextResponse.json({ error: "Request not found or already processed." }, { status: 404 });
  }

  const { data: plan } = await adminClient.from("plans").select("price_xaf, price_xaf_yearly, name").eq("id", planId).single();
  if (!plan) return NextResponse.json({ error: "Plan not found." }, { status: 404 });

  let amount = billingInterval === "yearly" ? Number(plan.price_xaf_yearly) : Number(plan.price_xaf);

  const addonIds: string[] = signupRequest.requested_addon_ids || [];
  if (addonIds.length > 0) {
    const { data: selectedAddons } = await adminClient.from("addons").select("price_xaf").in("id", addonIds);
    amount += (selectedAddons || []).reduce((sum, a) => sum + Number(a.price_xaf), 0);
  }

  try {
    // No real user exists yet — the customer's requestId stands in for
    // Fapshi's userId field (just their own tracking, not ours), and
    // externalId only needs to be unique and match Fapshi's allowed
    // character set (letters/digits/hyphens/underscores — a UUID with
    // hyphens is fine).
    const result = await fapshiDirectPay({
      amount,
      phone,
      medium,
      userId: signupRequest.id,
      externalId: `admin-request-${signupRequest.id}`,
      message: `Ringo Connect — ${plan.name} plan (for ${signupRequest.full_name})`,
    });

    await adminClient
      .from("signup_requests")
      .update({ pending_fapshi_trans_id: result.transId })
      .eq("id", params.id);

    // An admin started an online charge for a signup request: who, which request, which Fapshi transaction and how much. Never the customer's phone number.
    await recordAudit(adminClient, { actorId: admin.id, action: "request_charge_started", details: { requestId: params.id, transId: result.transId, amount, medium, planId } });

    return NextResponse.json({ transId: result.transId });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Could not start the charge." }, { status: 502 });
  }
}