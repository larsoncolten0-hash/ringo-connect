import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { profileHasCategory } from "@/lib/categories";
import { getPlatformSettings } from "@/lib/platformSettings";
import { isPublicProfileSuspended } from "@/lib/publicProfileVisibility";
import { fetchCoverDataUrl } from "@/lib/music/promo/cover";
import { promoEligibility } from "@/lib/music/promo/eligibility";
import { CATEGORY_DEFAULT_THEME, normalizeCategory, normalizeFormat, normalizeLocale, normalizePlatforms, normalizeTheme } from "@/lib/music/promo/model";
import { renderPromoPng } from "@/lib/music/promo/render";
import { songPublicUrl } from "@/lib/music/promo/urls";

// Ringo Music Promo Studio: the promotional flyer PNG for ONE of the signed-in artist's own songs, generated on demand (nothing is stored). Everything on the flyer is read here, from the song
// and the artist's profile; the query string only picks the look (category / format / theme / platforms / language), never any content, so a flyer can never say anything the song record does not.
//   GET /api/music/promo/<trackId>?category=out_now|now_available|new_music|now_playing&format=square|portrait|landscape&theme=<one of the 12>&platforms=spotify,audiomack,youtube,deezer&lang=en|fr[&download=1]
//   platforms is honoured only for out_now and now_playing; for the other two it is ignored (no external platform is ever drawn). Unknown values fall back to safe defaults.
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRIVATE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, { params }: { params: { id: string } }) {
  if (!UUID.test(params.id)) return NextResponse.json({ error: "Song not found." }, { status: 404, headers: PRIVATE });

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401, headers: PRIVATE });

  const { data: profile } = await supabase.from("profiles").select("*").eq("user_id", user.id).single();
  if (!profile || !profileHasCategory(profile, "music_entertainment")) return NextResponse.json({ error: "Not available." }, { status: 403, headers: PRIVATE });

  const { data: track } = await supabase
    .from("tracks")
    .select("id, profile_id, title, artist_name, cover_image_url, price, available, release_id")
    .eq("id", params.id)
    .eq("profile_id", profile.id)
    .maybeSingle();
  if (!track) return NextResponse.json({ error: "Song not found." }, { status: 404, headers: PRIVATE });

  const [settings, suspended] = await Promise.all([getPlatformSettings(), isPublicProfileSuspended(profile.username)]);
  const eligibility = promoEligibility({ profile, track, fapshiEnabled: settings.fapshiEnabled, suspended });
  if (!eligibility.ok) return NextResponse.json({ error: "This song cannot be promoted yet.", reason: eligibility.reason }, { status: 409, headers: PRIVATE });

  const query = new URL(request.url).searchParams;
  const format = normalizeFormat(query.get("format"));
  const category = normalizeCategory(query.get("category"));
  const artist = String(track.artist_name || "").trim() || String(profile.name || "").trim() || String(profile.username || "");

  try {
    const png = await renderPromoPng({
      locale: normalizeLocale(query.get("lang")),
      format,
      category,
      theme: normalizeTheme(query.get("theme"), CATEGORY_DEFAULT_THEME[category]),
      platforms: normalizePlatforms(category, query.get("platforms")),
      title: track.title,
      artist,
      coverDataUrl: await fetchCoverDataUrl(track.cover_image_url),
      whatsapp: profile.whatsapp_number ?? null,
      url: songPublicUrl(profile.username, track.id),
      payments: eligibility.payments,
    });
    const base = `${artist}-${track.title}-${format}`.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "flyer";
    const headers: Record<string, string> = { ...PRIVATE, "Content-Type": "image/png", "Content-Length": String(png.length) };
    if (query.get("download") === "1") headers["Content-Disposition"] = `attachment; filename="${base}.png"`;
    return new NextResponse(new Uint8Array(png), { status: 200, headers });
  } catch (err) {
    console.error("music promo flyer failed:", (err as Error)?.message || err);
    const undrawable = (err as Error)?.message === "promo_text_not_drawable";
    return NextResponse.json({ error: undrawable ? "This song's title or artist name uses characters the flyer cannot draw." : "The flyer could not be prepared." }, { status: undrawable ? 422 : 500, headers: PRIVATE });
  }
}
