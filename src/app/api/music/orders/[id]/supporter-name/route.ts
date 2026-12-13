import { createAdminClient } from "@/lib/supabase/server";
import { authorizeRequest, PRIVATE_HEADERS } from "@/lib/music/access/http";
import { cleanSupporterName, SUPPORTER_NAME_MAX } from "@/lib/music/certificate/name";
import { NextResponse } from "next/server";

// The buyer's optional "Name for Appreciation Certificate". It is stored on the order (music_orders.supporter_name) and printed on the certificate that is attached to the delivery email
// after the existing, server-side-verified payment. This route is NOT part of checkout, payment or delivery: checkout never waits for it, a failure here changes nothing about the order, and it only
// ever writes that one column.
//
// Authorisation is the music order's own access key (x-order-key, handed to the buyer's browser once at checkout) or a signed-in owner, exactly like the receipt and order routes (access/http.ts): the
// order id alone grants nothing, and a wrong key and an unknown order give the same answer. The name is cleaned and limited to 40 characters here; blank means "anonymous" (stored as NULL).
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request, { params }: { params: { id: string } }) {
  if (!UUID.test(params.id)) return NextResponse.json({ error: "Order not found." }, { status: 404, headers: PRIVATE_HEADERS });

  const access = await authorizeRequest(request, params.id);
  if (!access.ok) return NextResponse.json({ error: "Order not found." }, { status: 404, headers: PRIVATE_HEADERS });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || !("name" in body)) return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: PRIVATE_HEADERS });

  const parsed = cleanSupporterName((body as { name?: unknown }).name);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error === "too_long" ? `Use ${SUPPORTER_NAME_MAX} characters or fewer.` : "That name can't be used.", code: parsed.error },
      { status: 400, headers: PRIVATE_HEADERS }
    );
  }

  const { error } = await createAdminClient().from("music_orders").update({ supporter_name: parsed.value }).eq("id", params.id);
  if (error) {
    // 42703 = undefined_column: the supporter_name migration has not been applied yet. The certificate is then anonymous; say so honestly instead of pretending it saved.
    const missing = (error as { code?: string }).code === "42703" || /supporter_name/.test(error.message || "");
    return NextResponse.json({ error: missing ? "Certificate names are not available yet." : "Could not save the name.", code: missing ? "unavailable" : "failed" }, { status: missing ? 503 : 500, headers: PRIVATE_HEADERS });
  }
  return NextResponse.json({ ok: true, name: parsed.value }, { headers: PRIVATE_HEADERS });
}
