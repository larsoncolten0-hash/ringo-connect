import { NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/customer/session";
import { buildAccessDeps } from "@/lib/music/access/deps";
import { redeemUnlock } from "@/lib/music/access/engine";
import { PRIVATE_HEADERS } from "@/lib/music/access/http";
import { looksLikeUuid } from "@/lib/music/delivery/token";

export const dynamic = "force-dynamic";

// POST { token } — exchanges the single-use unlock link from the "access your purchase" email for a NEW access key.
//
// The exchange is atomic in the database (the token is marked used in the same transaction that enforces the order, retires
// every older checkout / email / recovery key for it and stores the new key's hash). It is bound to ONE order: a token issued
// for a different order is refused. Every failure — wrong, expired, used, retired, foreign — is the same 400.
const MAX_BODY_CHARS = 300;
const refuse = () => NextResponse.json({ ok: false }, { status: 400, headers: PRIVATE_HEADERS });

export async function POST(request: Request, { params }: { params: { id: string } }) {
  if (!isSameOrigin(request)) return NextResponse.json({ ok: false }, { status: 403, headers: PRIVATE_HEADERS });
  if (!looksLikeUuid(params.id)) return refuse();

  let token: unknown;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_CHARS) return refuse();
    token = JSON.parse(raw)?.token;
  } catch {
    return refuse();
  }

  const key = await redeemUnlock(buildAccessDeps(), params.id, token);
  return key ? NextResponse.json({ ok: true, key }, { headers: PRIVATE_HEADERS }) : refuse();
}
