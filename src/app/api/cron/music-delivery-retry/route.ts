import crypto from "crypto";
import { NextResponse } from "next/server";
import { runDeliverySweep } from "@/lib/music/delivery/sweep";

// Safety-net sweep for music purchases (src/lib/music/delivery/sweep.ts). It catches the fan who closed the page:
//   1. a Mobile Money payment that succeeded at Fapshi while nothing was polling it (re-verified through the same
//      server-side check the fan's own polls use),
//   2. a paid song/release order that has no delivery row,
//   3. a delivery that failed, was interrupted mid-send, or whose payment confirmation never activated it.
// It is NOT the primary retry path — the order polls the fan's own browser already makes retry on the spot
// (src/lib/music/delivery/hooks.ts). Every step goes through the same idempotent code and the same atomic claim as
// every other caller, so it can run alongside them (or twice) without double-sending or double-charging.
//
// Protected like the other cron routes: an unset CRON_SECRET rejects everything, comparison is constant-time, and
// the response carries counts only.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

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
    const summary = await runDeliverySweep({ timeBudgetMs: TIME_BUDGET_MS });
    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    console.error("[music-delivery] retry sweep failed:", (err as Error)?.message || err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
