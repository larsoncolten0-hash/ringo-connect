import { NextResponse } from "next/server";
import { assertAdmin } from "@/lib/assertAdmin";
import { getDeliveryMonitor } from "@/lib/music/delivery/monitor";

// Admin-only snapshot of the music delivery pipeline. The response carries buyers' email addresses, so it is gated
// by assertAdmin exactly like every other admin route and is never cacheable.
export const dynamic = "force-dynamic";

export async function GET() {
  const admin = await assertAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    return NextResponse.json(await getDeliveryMonitor(), { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    console.error("music delivery monitor failed:", (err as Error)?.message || err);
    return NextResponse.json({ error: "Could not load the delivery monitor." }, { status: 500 });
  }
}
