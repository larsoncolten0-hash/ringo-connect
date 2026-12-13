import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { buildDeliveryDeps } from "@/lib/music/delivery/deps";
import { authorizeDeliveryDownload } from "@/lib/music/delivery/engine";
import { looksLikeDeliveryToken, looksLikeUuid } from "@/lib/music/delivery/token";

// The secure download link in a music delivery email.
//
// The URL carries a per-purchase token (see src/lib/music/delivery/token.ts) — NOT the order id, which other
// public routes accept as a key. The token authorises exactly the tracks of the ONE order it was issued for, for
// a limited time, and only while that order is paid; a resend retires it. It never reveals the private file's
// storage path or a permanent URL: success is a redirect to a fresh 10-minute signed URL, the same lifetime the
// signed-in My Ringo download uses. Every failure is the same 404, so a guessed link learns nothing.
export const dynamic = "force-dynamic";

const NOT_FOUND = () =>
  NextResponse.json({ error: "This download link is not valid or has expired." }, { status: 404, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

export async function GET(_request: Request, { params }: { params: { token: string; trackId: string } }) {
  if (!looksLikeDeliveryToken(params.token) || !looksLikeUuid(params.trackId)) return NOT_FOUND();

  const admin = createAdminClient();
  const target = await authorizeDeliveryDownload(buildDeliveryDeps(admin), params.token, params.trackId).catch(() => null);
  if (!target) return NOT_FOUND();

  const { data: signed, error } = await admin.storage.from("protected-audio").createSignedUrl(target.path, 600, { download: target.fileName });
  if (error || !signed) {
    return NextResponse.json({ error: "Could not prepare your download — try again." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }

  return NextResponse.redirect(signed.signedUrl, { status: 302, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
