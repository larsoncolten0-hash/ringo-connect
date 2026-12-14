import { notFound, redirect } from "next/navigation";
import { requireMusicProfile } from "@/lib/musicAuth";
import { getPlatformSettings } from "@/lib/platformSettings";
import { isPublicProfileSuspended } from "@/lib/publicProfileVisibility";
import { allowedCoverHosts, isFetchableCoverUrl } from "@/lib/music/promo/cover";
import { promoEligibility } from "@/lib/music/promo/eligibility";
import { formatWhatsappDisplay } from "@/lib/music/promo/phone";
import { PAYMENT_NAMES } from "@/lib/music/promo/paymentLogos";
import { displayUrl, songPublicUrl } from "@/lib/music/promo/urls";
import PromoStudio from "@/components/music/promo/PromoStudio";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// One song's flyer studio. Everything shown as "taken from your profile" is read here from the song and profile records; the flyer itself is produced by /api/music/promo/<id>.
export default async function MusicPromotionStudioPage({ params }: { params: { id: string } }) {
  if (!UUID.test(params.id)) notFound();
  const { supabase, profile } = await requireMusicProfile();

  const { data: track } = await supabase
    .from("tracks")
    .select("id, profile_id, title, artist_name, cover_image_url, price, available, release_id")
    .eq("id", params.id)
    .eq("profile_id", profile.id)
    .maybeSingle();
  if (!track) notFound();

  const [settings, suspended] = await Promise.all([getPlatformSettings(), isPublicProfileSuspended(profile.username)]);
  const eligibility = promoEligibility({ profile, track, fapshiEnabled: settings.fapshiEnabled, suspended });
  if (!eligibility.ok) redirect("/dashboard/music/promotion");

  return (
    <PromoStudio
      trackId={track.id}
      title={track.title}
      artist={String(track.artist_name || "").trim() || String(profile.name || "").trim() || String(profile.username || "")}
      url={displayUrl(songPublicUrl(profile.username, track.id))}
      whatsapp={formatWhatsappDisplay(profile.whatsapp_number)}
      payments={eligibility.payments.map((id) => PAYMENT_NAMES[id])}
      coverUsable={isFetchableCoverUrl(track.cover_image_url, allowedCoverHosts())}
    />
  );
}
