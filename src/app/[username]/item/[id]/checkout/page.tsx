import { isPublicProfileSuspended } from "@/lib/publicProfileVisibility";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { profileHasCategory } from "@/lib/categories";
import { getCustomerFromCookie } from "@/lib/customer/session";
import CheckoutModeSwitch from "@/components/checkout/CheckoutModeSwitch";
import { productImages } from "@/components/catalog/productHref";
import { getCheckoutBlock } from "@/lib/productCheckout/availability";
import { MAX_QUANTITY } from "@/lib/productCheckout/constants";
import { isUuid } from "@/lib/productCheckout/validation";
import { LOW_INVENTORY_THRESHOLD } from "@/lib/ticketTypes";
import { getProtectionSettings } from "@/lib/protectionSettings";

// The customer checkout for a catalogue product (V1: single product, Fapshi Mobile Money, XAF).
// Server component: it loads the profile + product, asks the SAME eligibility rules the order API
// enforces whether checkout is possible, and hands the client only what it needs to display. Prices,
// totals, stock and payment status are always decided by the backend; nothing here is authoritative.
export const dynamic = "force-dynamic";

async function getItem(username: string, id: string) {
  const supabase = createClient();
  // The profile read and the suspension check both start from the username: they run together.
  const [{ data: profile }, suspended] = await Promise.all([
    supabase
      .from("profiles")
      .select("*, products(*)")
      .eq("username", username)
      .eq("published", true)
      .single(),
    isPublicProfileSuspended(username),
  ]);
  if (!profile) return null;
  if (suspended) return null;
  const product = (profile.products || []).find((p: any) => p.id === id);
  if (!product) return null;
  return { profile, product };
}

export async function generateMetadata({ params }: { params: { username: string; id: string } }): Promise<Metadata> {
  const found = await getItem(params.username, params.id);
  if (!found) return { robots: { index: false, follow: false } };
  return { title: `${found.product.name} — ${found.profile.name || found.profile.username}`, robots: { index: false, follow: false } };
}

export default async function ProductCheckoutRoute({
  params,
  searchParams,
}: {
  params: { username: string; id: string };
  searchParams: { order?: string };
}) {
  const found = await getItem(params.username, params.id);
  if (!found) return notFound();
  const { profile, product } = found;
  // Music & Entertainment artists sell merchandise through this same checkout (songs and releases use the Music Store, never this lane).
  const isMusic = profileHasCategory(profile, "music_entertainment");

  // Returning to an order (refresh, or a receipt link) must still work even if checkout has since
  // been switched off, so the block only applies to starting a NEW checkout.
  const orderId = typeof searchParams?.order === "string" && isUuid(searchParams.order) ? searchParams.order : null;
  const block = await getCheckoutBlock(profile, product, 1);

  // Ringo Protection is only ever offered when Normal Payment itself would be available (same
  // underlying commerce/Fapshi plumbing) AND an admin has explicitly turned it on with a configured
  // fee rate — never assumed, never enabled client-side. See getProtectionSettings() (Phase 1,
  // unmodified here).
  const protectionSettings = await getProtectionSettings();
  // Digital Products V1: Ringo Protection is Normal Payment only — never offered for a digital
  // product, regardless of the platform-wide setting. See checkProtectionEligibility for the
  // matching server-side backstop (defense in depth, same posture as the Music refusal there).
  // Never offered to a Music & Entertainment artist's merchandise, whatever the platform setting is (checkProtectionEligibility refuses it server-side too).
  const protectionAvailable =
    block === null && protectionSettings.protectionEnabled && protectionSettings.protectionFeeRate !== null && !isMusic && product.product_type !== "digital";

  // A signed-in Ringo customer's own details, to prefill their own form. Guests are unaffected.
  const session = await getCustomerFromCookie();

  const stock: number | null = typeof product.inventory_count === "number" ? product.inventory_count : null;
  const price = Number(product.price);

  return (
    <CheckoutModeSwitch
      protectionAvailable={protectionAvailable}
      protectionFeeRate={protectionSettings.protectionFeeRate}
      product={{
        id: product.id,
        name: product.name || "",
        description: product.description || null,
        image: productImages(product)[0] || null,
        unitPrice: Number.isFinite(price) ? price : 0,
        currency: profile.currency || "XAF",
        maxQuantity: Math.max(1, Math.min(MAX_QUANTITY, stock === null ? MAX_QUANTITY : stock)),
        lowStock: stock !== null && stock > 0 && stock <= LOW_INVENTORY_THRESHOLD ? stock : null,
      }}
      seller={{ name: profile.name || profile.username, username: profile.username }}
      theme={{
        accent: profile.theme_color || "#D4A954",
        bg: profile.background_color || "#0A0A0A",
        fg: profile.text_color || "#FAFAFA",
      }}
      productHref={`/${profile.username}/item/${product.id}`}
      sellerHref={`/${profile.username}`}
      prefill={session ? { name: session.customer.name, phone: session.customer.phone, email: session.customer.email } : undefined}
      initialOrderId={orderId}
      unavailableCode={orderId ? null : block}
    />
  );
}
