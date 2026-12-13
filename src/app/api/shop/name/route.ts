import { createClient, createAdminClient } from "@/lib/supabase/server";
import { profileHasCategory } from "@/lib/categories";
import { sanitizeShopName, SHOP_NAME_MAX } from "@/lib/shopName";
import { NextResponse } from "next/server";

// An artist renames their independent Shop (profiles.shop_name; blank = back to "Merch"). Owner only and Music & Entertainment only: the profile is
// resolved from the signed-in session (never from the request), the name is validated here (the frontend check is a convenience), and the write is
// scoped to that one profile row. Nothing else about the profile or the shop can be changed through this route.
export async function PATCH(request: Request) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || !("shop_name" in body)) return NextResponse.json({ error: "Invalid request." }, { status: 400 });

  const { data: profile } = await supabase.from("profiles").select("id, user_id, category, categories, is_demo").eq("user_id", user.id).maybeSingle();
  if (!profile || profile.user_id !== user.id) return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  if (!profileHasCategory(profile as any, "music_entertainment")) return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  if (profile.is_demo === true) return NextResponse.json({ error: "Not available in demo mode." }, { status: 403 });

  const parsed = sanitizeShopName((body as any).shop_name);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error === "too_long" ? `Use ${SHOP_NAME_MAX} characters or fewer.` : "That name can't be used.", code: parsed.error }, { status: 400 });
  }

  const { error } = await createAdminClient().from("profiles").update({ shop_name: parsed.value }).eq("id", profile.id).eq("user_id", user.id);
  if (error) {
    // 42703 = undefined_column: the shop-name migration has not been applied yet. Say so instead of pretending it saved.
    const missing = (error as any).code === "42703" || /shop_name/.test(error.message || "");
    return NextResponse.json({ error: missing ? "Shop names are not available yet." : "Could not save the name.", code: missing ? "unavailable" : "failed" }, { status: missing ? 503 : 500 });
  }
  return NextResponse.json({ ok: true, shop_name: parsed.value }, { headers: { "Cache-Control": "private, no-store" } });
}
