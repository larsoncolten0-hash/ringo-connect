import { NextResponse } from "next/server";
import { getCustomerFromCookie, isSameOrigin } from "@/lib/customer/session";
import { resolveOwnedOrderIds } from "@/lib/customer/orderLinks";
import { buildDeliveryDeps } from "@/lib/music/delivery/deps";
import { requestResend } from "@/lib/music/delivery/engine";
import { looksLikeUuid } from "@/lib/music/delivery/token";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POST { order_id } — "email me my purchased music again".
//
//   * The customer comes from the My Ringo session cookie only, and must OWN the order (an order linked to their
//     session at checkout — resolveOwnedOrderIds). Anything else is the same 404, never "exists but not yours".
//   * It can only re-send what was already bought: the purchase is re-verified (a verified delivery on record, or
//     Fapshi asked again), and it can never create an order, a charge or an earnings row — the delivery engine has
//     no access to any of them.
//   * It always goes to the address stored at checkout, never to one supplied in this request.
//   * Rate limited by the database (restart_music_delivery's cooldown), so it cannot be used to spam an inbox.
const MAX_BODY_CHARS = 500;
const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return json({ ok: false, error: "forbidden" }, 403);
  const session = await getCustomerFromCookie();
  if (!session) return json({ ok: false, error: "not_signed_in" }, 401);

  let orderId: unknown;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_CHARS) return json({ ok: false, error: "invalid_body" }, 413);
    orderId = (JSON.parse(raw) as { order_id?: unknown })?.order_id;
  } catch {
    return json({ ok: false, error: "invalid_body" }, 400);
  }
  if (!looksLikeUuid(orderId)) return json({ ok: false, error: "not_found" }, 404);

  const owned = await resolveOwnedOrderIds({ id: session.customer.id }, "music_order");
  if (!owned.includes(orderId)) return json({ ok: false, error: "not_found" }, 404);

  try {
    const r = await requestResend(buildDeliveryDeps(), orderId);
    return json({ ok: r.result === "sent" || r.result === "queued", result: r.result }, 200);
  } catch {
    console.error(JSON.stringify({ scope: "customer_music_resend", result: "handler_error" }));
    return json({ ok: false, error: "server_error" }, 500);
  }
}
