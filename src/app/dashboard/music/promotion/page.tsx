import { requireMusicProfile } from "@/lib/musicAuth";
import { getPlatformSettings } from "@/lib/platformSettings";
import { isPublicProfileSuspended } from "@/lib/publicProfileVisibility";
import { promoEligibility } from "@/lib/music/promo/eligibility";
import PromoSongList, { type PromoListSong } from "@/components/music/promo/PromoSongList";

export const dynamic = "force-dynamic";

// Music Promotion: the artist's songs, each with a "Create Promotional Flyer" action. Read-only: nothing here changes a song, a price or a payment setting.
export default async function MusicPromotionPage() {
  const { supabase, profile } = await requireMusicProfile();

  const [{ data: tracks }, settings, suspended] = await Promise.all([
    supabase
      .from("tracks")
      .select("id, profile_id, title, artist_name, cover_image_url, price, available, release_id")
      .eq("profile_id", profile.id)
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: false }),
    getPlatformSettings(),
    isPublicProfileSuspended(profile.username),
  ]);

  const songs: PromoListSong[] = (tracks || []).map((track) => {
    const eligibility = promoEligibility({ profile, track, fapshiEnabled: settings.fapshiEnabled, suspended });
    return {
      id: track.id,
      title: track.title,
      artist: String(track.artist_name || "").trim() || String(profile.name || "").trim() || String(profile.username || ""),
      cover: track.cover_image_url || null,
      reason: eligibility.ok ? null : eligibility.reason,
    };
  });

  return <PromoSongList songs={songs} />;
}
