// Can this song be promoted with a "buy it on Ringo Connect" flyer, and which payment methods may the flyer show?
//
// This is a READ-ONLY mirror of the rules the real checkout already enforces; it changes none of them:
//   * src/components/music/MusicStorePage.tsx: a song is sold individually only when it is available, has a price and is not bundled in an EP/album (release_id); online payment exists only for XAF stores
//   * src/app/api/music/orders/route.ts: the same availability / price / release_id rule, and "Online payments aren't set up for this store's currency yet" for any non-XAF store
//   * src/app/api/music/orders/[id]/pay/route.ts: the platform's Mobile Money switch (fapshiEnabled) and the demo-account block; the only two providers it accepts are "mobile money" (MTN) and "orange money"
// When all of that holds, the checkout offers BOTH providers (MusicSongCheckout.tsx always lists the two), so the flyer shows both; otherwise it shows none and no flyer is offered, so it can never
// advertise a payment method the fan cannot use for that song.

export type PromoPayment = "mtn" | "orange";

export type PromoProfile = {
  id: string;
  username: string;
  name?: string | null;
  currency?: string | null;
  published?: boolean | null;
  is_demo?: boolean | null;
  whatsapp_number?: string | null;
};

export type PromoTrack = {
  id: string;
  profile_id: string;
  title: string;
  artist_name?: string | null;
  cover_image_url?: string | null;
  price?: number | string | null;
  available?: boolean | null;
  release_id?: string | null;
};

export type PromoIneligibleReason = "not_yours" | "not_published" | "suspended" | "demo" | "currency" | "payments_off" | "unavailable" | "no_price" | "bundled";

export type PromoEligibility = { ok: true; payments: PromoPayment[] } | { ok: false; reason: PromoIneligibleReason };

/** The payment methods the checkout offers for a buyable song, in display order. */
export const PROMO_PAYMENTS: readonly PromoPayment[] = ["mtn", "orange"];

export function promoEligibility(input: { profile: PromoProfile; track: PromoTrack; fapshiEnabled: boolean; suspended: boolean }): PromoEligibility {
  const { profile, track, fapshiEnabled, suspended } = input;
  if (!track || !profile || track.profile_id !== profile.id) return { ok: false, reason: "not_yours" };
  // the public song page 404s for an unpublished or suspended profile, so the QR code would lead nowhere
  if (profile.published !== true) return { ok: false, reason: "not_published" };
  if (suspended) return { ok: false, reason: "suspended" };
  if (profile.is_demo) return { ok: false, reason: "demo" };
  if ((profile.currency || "USD") !== "XAF") return { ok: false, reason: "currency" };
  if (!fapshiEnabled) return { ok: false, reason: "payments_off" };
  if (track.available === false) return { ok: false, reason: "unavailable" };
  if (track.release_id) return { ok: false, reason: "bundled" };
  if (!track.price || !(Number(track.price) > 0)) return { ok: false, reason: "no_price" };
  return { ok: true, payments: [...PROMO_PAYMENTS] };
}
