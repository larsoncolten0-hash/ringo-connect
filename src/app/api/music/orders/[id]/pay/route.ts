import { createAdminClient } from "@/lib/supabase/server";
import { buildMusicPayDeps } from "@/lib/music/pay/supabaseStore";
import { startMusicPayment } from "@/lib/music/pay/start";
import { NextResponse } from "next/server";

// Worst case in one request: the bounded check of an earlier attempt (about 10 s), the payment request itself (Fapshi's own timeout is 20 s), a few database calls, and
// - when an earlier attempt turns out to be paid - the verified confirmation, which can also send the receipt and deliver the MP3 (the same work pay-status gives 60 s).
// Without an explicit limit the host's default can cut the request short while a prompt may already be on the customer's phone.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

// Public: the fan paying for their own just-placed order, not an authenticated action. The amount is always re-read from the order's own stored total, never
// trusted from the client. Only ever applies to XAF orders declared as "mobile_money" at checkout: this route is the ONLY way a music_sale_earnings row ever
// gets created (in pay-status, once Fapshi confirms), so cash/card orders stay on the artist-confirms path.
//
// All of the rules (check an earlier attempt first, one attempt per order at a time, a unique externalId per attempt, checked writes, uncertain is never "failed")
// live in src/lib/music/pay/start.ts, where they are tested. Answers carry stable codes only: no provider text and no database text reaches the browser.
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const body = await request.json().catch(() => ({}));
  try {
    const out = await startMusicPayment(buildMusicPayDeps(createAdminClient()), params.id, { phone: body?.phone, medium: body?.medium });
    return NextResponse.json(out.body, { status: out.status, headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    // An unexpected exception can happen at any point, including after the provider accepted the request: it is NOT proof that nothing was sent.
    console.error(`[music-pay] unexpected error for order ${params.id}:`, (err as Error)?.message || err);
    return NextResponse.json({ code: "uncertain" }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  }
}
