import { createAdminClient } from "@/lib/supabase/server";
import { checkAndConfirmFapshiOrder } from "@/lib/musicOrderPayment";
import { retryMusicDeliveryIfDue } from "@/lib/music/delivery/hooks";
import { buildMusicRecoveryDeps, recoverMusicReference } from "@/lib/music/pay/recover";
import { NextResponse } from "next/server";

// Mirrors /api/signup-requests/[id]/pay-status exactly, including this
// force-dynamic export — without it this handler (reads no cookies, only
// a URL param) is statically optimizable, so the FIRST response (almost
// always "CREATED", checked moments after direct-pay is initiated) gets
// cached and every later poll replays that same frozen snapshot forever
// instead of re-checking Fapshi.
export const dynamic = "force-dynamic";
// A confirmation here may also send the purchased MP3 by email (attachment download + upload).
export const maxDuration = 60;

// Public — same fan-facing pattern as the pay route this checks on. Never
// trusts a claimed status from the client, always re-verifies with an
// authenticated GET straight to Fapshi (see checkAndConfirmFapshiOrder,
// shared with /api/music/orders/[id] so a fan who takes longer than this
// screen's own short polling window to approve the prompt still gets
// marked 'paid' automatically once they do, no artist involved).
// At most one provider lookup per order every 30 s per server instance: a customer polling every few seconds must not turn into a stream of lookups.
const lastRecoveryTry = new Map<string, number>();
const RECOVERY_RETRY_MS = 30_000;

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const admin = createAdminClient();

  let { data: order } = await admin
    .from("music_orders")
    .select(
      "id, total, pending_fapshi_trans_id, payment_status, payment_method, created_at, updated_at, profiles(id, user_id, currency), music_order_items(item_type)"
    )
    .eq("id", params.id)
    .single();

  // A payment Fapshi accepted but whose reference was never stored on the order: look for it (read-only), attach it, and verify it through the normal path below.
  if (order && !order.pending_fapshi_trans_id && order.payment_status !== "paid" && Date.now() - (lastRecoveryTry.get(order.id) ?? 0) > RECOVERY_RETRY_MS) {
    lastRecoveryTry.set(order.id, Date.now());
    if (lastRecoveryTry.size > 500) lastRecoveryTry.clear();
    try {
      if ((await recoverMusicReference(buildMusicRecoveryDeps(admin), order as any)) === "attached") {
        const { data: again } = await admin
          .from("music_orders")
          .select("id, total, pending_fapshi_trans_id, payment_status, payment_method, created_at, updated_at, profiles(id, user_id, currency), music_order_items(item_type)")
          .eq("id", params.id)
          .single();
        if (again) order = again;
      }
    } catch {
      /* unknown right now: the answer below is unchanged */
    }
  }

  if (!order?.pending_fapshi_trans_id) {
    return NextResponse.json({ error: "No payment has been started for this order." }, { status: 404 });
  }

  if (order.payment_status === "paid") {
    // Already resolved by an earlier check — report success again rather
    // than re-checking Fapshi or double-creating the earnings row.
    await retryMusicDeliveryIfDue(order.id);
    return NextResponse.json({ status: "SUCCESSFUL" });
  }

  try {
    const status = await checkAndConfirmFapshiOrder(admin, order as any);
    return NextResponse.json({ status });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Could not check payment status." }, { status: 502 });
  }
}
