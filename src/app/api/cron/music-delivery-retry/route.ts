import crypto from "crypto";
import { NextResponse } from "next/server";
import { buildDeliveryDeps } from "@/lib/music/delivery/deps";
import { retryDelivery } from "@/lib/music/delivery/engine";

// Safety-net sweep for music delivery emails: retries a delivery that failed, was interrupted mid-send, or whose
// payment confirmation never got to activate it. It is NOT the primary retry path — the order polls the fan's own
// browser already makes retry on the spot (src/lib/music/delivery/hooks.ts) — it only catches the fan who closed
// the tab. It goes through the same claim as every other caller, so it can run alongside them (or twice) without
// double-sending, and it can only act on orders that already have a delivery row.
//
// Protected like the other cron routes: an unset CRON_SECRET rejects everything, comparison is constant-time, and
// the response carries counts only.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BATCH = 20;
const TIME_BUDGET_MS = 50_000;

function authorised(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

export async function GET(request: Request) {
  if (!authorised(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const deps = buildDeliveryDeps();
    const orderIds = await deps.store.listDue(BATCH);
    const started = Date.now();
    const counts: Record<string, number> = {};
    for (const id of orderIds) {
      if (Date.now() - started > TIME_BUDGET_MS) break;
      const outcome = await retryDelivery(deps, id).catch(() => "failed" as const);
      counts[outcome] = (counts[outcome] || 0) + 1;
    }
    return NextResponse.json({ ok: true, considered: orderIds.length, ...counts });
  } catch (err) {
    console.error("[music-delivery] retry sweep failed:", (err as Error)?.message || err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
