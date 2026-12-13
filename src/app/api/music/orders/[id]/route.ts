import { createAdminClient } from "@/lib/supabase/server";
import { checkAndConfirmFapshiOrder } from "@/lib/musicOrderPayment";
import { retryMusicDeliveryIfDue } from "@/lib/music/delivery/hooks";
import { authorizeRequest, PRIVATE_HEADERS } from "@/lib/music/access/http";
import { NextResponse } from "next/server";

// Reachable without a login (a guest checkout has no account), but the order's id is NOT the access control: the caller needs a
// credential (the checkout key the buyer's browser holds, a grant, a signed-in owner, or — for orders that predate the control —
// the legacy policy), see src/lib/music/access/engine.ts. The decision is made BEFORE the order is read, and "no such order",
// "protected order" and "wrong credential" are one identical 404, so this cannot be used to probe which ids exist, to read
// anything about an order, or to trigger the payment re-check below for someone else's order. (The buyer's payment progress
// during checkout comes from /pay-status, which returns the status only.)
export const dynamic = "force-dynamic";
// A confirmation here may also send the purchased MP3 by email (attachment download + upload).
export const maxDuration = 60;

export async function GET(request: Request, { params }: { params: { id: string } }) {
  const notFound = () => NextResponse.json({ error: "Order not found." }, { status: 404, headers: PRIVATE_HEADERS });

  const access = await authorizeRequest(request, params.id);
  if (!access.ok) return notFound();

  const admin = createAdminClient();

  const { data: order } = await admin
    .from("music_orders")
    .select(`*, music_order_items(*, digital_tickets(id, ticket_code, status)), profiles(id, name, username, currency, user_id)`)
    .eq("id", params.id)
    .maybeSingle();

  if (!order) return notFound();

  // MusicStorePage's confirmation screen polls this route every 4s for as
  // long as the fan has it open — piggyback a real Fapshi re-check onto
  // that same poll (rather than only the pay route's own short-lived
  // pay-status loop) so a Mobile Money payment that takes longer than that
  // initial window to approve on the fan's phone still unlocks Play/
  // Download the moment it actually goes through, automatically, with no
  // artist confirmation ever required. A no-op for cash orders (no
  // pending_fapshi_trans_id) and for one already 'paid'.
  let paymentStatus = order.payment_status;
  if (paymentStatus !== "paid" && order.pending_fapshi_trans_id) {
    try {
      const status = await checkAndConfirmFapshiOrder(admin, order as any);
      if (status === "SUCCESSFUL") paymentStatus = "paid";
    } catch {
      // Fapshi unreachable this tick — keep the last-known status, next
      // poll (4s later) tries again.
    }
  }

  // Already paid (just now, or on an earlier poll): give any unfinished MP3 email delivery another chance. A no-op
  // once it has been sent, and backs off between failed attempts.
  if (paymentStatus === "paid") await retryMusicDeliveryIfDue(order.id);

  // Internal payment references are never part of a response: the browser only learns whether a payment is pending.
  const paymentPending = !!order.pending_fapshi_trans_id;

  return NextResponse.json(
    {
      id: order.id,
      order_number: order.order_number,
      status: order.status,
      payment_method: order.payment_method,
      payment_status: paymentStatus,
      payment_pending: paymentPending,
      subtotal: order.subtotal,
      total: order.total,
      created_at: order.created_at,
      artist_name: order.profiles?.name || order.profiles?.username,
      currency: order.profiles?.currency || "USD",
      items: (order.music_order_items || []).map((i: any) => ({
        id: i.id,
        item_type: i.item_type,
        track_id: i.track_id,
        name: i.name_snapshot,
        price: i.price_snapshot,
        quantity: i.quantity,
        line_total: i.line_total,
        // A ticket line's individual digital passes — one per physical ticket (quantity 3 → 3 codes), each opens its own
        // QR pass page at /m/[username]/ticket-pass/[code]. Empty for every non-ticket line.
        tickets: (i.digital_tickets || []).map((dt: any) => ({ id: dt.id, code: dt.ticket_code, status: dt.status })),
      })),
    },
    { headers: PRIVATE_HEADERS }
  );
}
