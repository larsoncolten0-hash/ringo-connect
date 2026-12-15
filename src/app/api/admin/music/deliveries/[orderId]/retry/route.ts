import { NextResponse } from "next/server";
import { assertAdmin } from "@/lib/assertAdmin";
import { createAdminClient } from "@/lib/supabase/server";
import { buildDeliveryDeps } from "@/lib/music/delivery/deps";
import { adminRetryDelivery } from "@/lib/music/delivery/engine";
import { looksLikeUuid } from "@/lib/music/delivery/token";

// Admin-only: push one music delivery on again, optionally to a corrected address (the usual cause of a delivery that
// "was sent" but never arrived is a typo in the address typed at checkout). It re-runs the delivery only — it cannot
// create an order, a charge or an earnings row, it re-checks that the order is paid, and a delivery that already went
// out is re-sent only when `confirm_resend` is true. The new address is never echoed back or written to the audit log.
export const maxDuration = 60;

export async function POST(request: Request, { params }: { params: { orderId: string } }) {
  const admin = await assertAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!looksLikeUuid(params.orderId)) return NextResponse.json({ error: "Order not found." }, { status: 404 });

  const body = await request.json().catch(() => ({}));
  const adminClient = createAdminClient();
  try {
    const result = await adminRetryDelivery(buildDeliveryDeps(adminClient), params.orderId, {
      newEmail: typeof body?.email === "string" ? body.email : null,
      confirmResend: body?.confirm_resend === true,
    });
    await adminClient.from("admin_audit_log").insert({
      admin_id: admin.id,
      action: "retry_music_delivery",
      details: { orderId: params.orderId, result: result.result, addressChanged: typeof body?.email === "string" && body.email.trim() !== "" },
    });
    const status = result.result === "invalid_email" ? 400 : result.result === "not_found" ? 404 : 200;
    return NextResponse.json({ ok: status === 200, ...result }, { status, headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    console.error(`admin music delivery retry failed for order ${params.orderId}:`, (err as Error)?.message || err);
    return NextResponse.json({ error: "Could not retry this delivery." }, { status: 500 });
  }
}
