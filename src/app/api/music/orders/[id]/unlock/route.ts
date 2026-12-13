import { NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/customer/session";
import { buildAccessDeps } from "@/lib/music/access/deps";
import { requestUnlock } from "@/lib/music/access/engine";
import { PRIVATE_HEADERS } from "@/lib/music/access/http";
import { looksLikeUuid } from "@/lib/music/delivery/token";

export const dynamic = "force-dynamic";

// POST { locale? } — "email me an access link" for an order.
//
// Public (the person asking has, by definition, lost their credential), so it is built to reveal nothing and to be useless
// for abuse:
//   * It answers { ok: true } for EVERY well-formed request — an unknown order, an unpaid one, one with no address on file and
//     one that was rate limited are indistinguishable (nor does it say where the email goes).
//   * The link is sent only to the address stored on the order, never to anything in the request.
//   * Per order: at most 1 request per 5 minutes and 5 per day, enforced atomically in the database; a newer request retires
//     the previous unused link. The link itself is single use and expires in 15 minutes.
//   * It must come from this site (same-origin), so another site cannot make a visitor's browser trigger emails.
const MAX_BODY_CHARS = 200;
const ok = () => NextResponse.json({ ok: true }, { headers: PRIVATE_HEADERS });

export async function POST(request: Request, { params }: { params: { id: string } }) {
  if (!isSameOrigin(request)) return NextResponse.json({ ok: false }, { status: 403, headers: PRIVATE_HEADERS });

  let locale: "en" | "fr" = "en";
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_CHARS) return NextResponse.json({ ok: false }, { status: 413, headers: PRIVATE_HEADERS });
    if (raw.trim()) locale = JSON.parse(raw)?.locale === "fr" ? "fr" : "en";
  } catch {
    return NextResponse.json({ ok: false }, { status: 400, headers: PRIVATE_HEADERS });
  }

  if (looksLikeUuid(params.id)) await requestUnlock(buildAccessDeps(), params.id, locale);
  return ok();
}
