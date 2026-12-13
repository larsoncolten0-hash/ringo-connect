// Application-level eligibility for product checkout. Pure. This mirrors the gates inside
// create_product_order() on purpose (defence in depth): it lets the API answer with a stable code
// before touching stock, while the database function stays the authority.

import { SUPPORTED_CURRENCY } from "./constants";
import type { CheckoutErrorCode } from "./errors";
import { isWholeAmount, toCents } from "./money";
import type { CommerceSettings, OrderRow, ProductRow, ProfileRow } from "./types";

export const profileCurrency = (profile: Pick<ProfileRow, "currency">): string =>
  (profile.currency && profile.currency.trim() ? profile.currency.trim() : "USD").toUpperCase();

export const isMusicProfile = (profile: Pick<ProfileRow, "category" | "categories">): boolean =>
  profile.category === "music_entertainment" || !!profile.categories?.includes("music_entertainment");

function platformAndProfileGate(settings: CommerceSettings, profile: ProfileRow | null): CheckoutErrorCode | null {
  if (!settings.commerceEnabled || settings.commissionRate === null || settings.commissionRate === undefined) return "commerce_disabled";
  if (!settings.fapshiEnabled) return "payment_provider_unavailable";
  if (!profile || !profile.published || profile.is_demo) return "profile_unavailable";
  // Music & Entertainment artists sell merchandise through this same checkout (their songs and releases never do: those keep the Music purchase system),
  // so there is no music refusal here any more. It is also gone from create_product_order() (supabase/migrations/2027-01-19_music_shop_product_orders.sql).
  return null;
}

/** Profile-level gates: platform switches, profile state and currency. (Music & Entertainment artists pass them like any other category.) */
export function checkProfileEligibility(input: { settings: CommerceSettings; profile: ProfileRow | null }): CheckoutErrorCode | null {
  const { settings, profile } = input;
  const gate = platformAndProfileGate(settings, profile);
  if (gate) return gate;
  if (profileCurrency(profile as ProfileRow) !== SUPPORTED_CURRENCY) return "commerce_currency_unsupported";
  return null;
}

/**
 * Product-level gates: belongs to the profile, available, named, positively priced, whole-XAF total and
 * enough stock. Pure and browser-safe, so the editor can apply the SAME rules the server does.
 */
export function checkProductEligibility(input: { product: ProductRow | null; profileId: string; quantity: number }): CheckoutErrorCode | null {
  const { product, profileId, quantity } = input;
  if (!product || product.profile_id !== profileId) return "product_unavailable";
  if (product.available === false) return "product_unavailable";
  if (!product.name || !product.name.trim()) return "product_unavailable";
  const priceCents = toCents(product.price);
  if (priceCents === null || priceCents <= 0) return "product_unavailable";
  if (!isWholeAmount((priceCents * quantity) / 100)) return "product_price_unsupported"; // Fapshi moves whole XAF
  if (product.inventory_count !== null && product.inventory_count !== undefined && product.inventory_count < quantity) return "insufficient_stock";
  // Digital Products V1: a digital product with no file uploaded yet can't be purchased — mirrors
  // the "name must be non-empty" gate above for the same reason (nothing to actually deliver).
  if (product.product_type === "digital" && !product.digital_file_path) return "product_unavailable";
  return null;
}

/** Can a NEW order be created for this product and quantity? (profile gates, then product gates) */
export function checkCommerceEligibility(input: {
  settings: CommerceSettings;
  profile: ProfileRow | null;
  product: ProductRow | null;
  quantity: number;
}): CheckoutErrorCode | null {
  const profileBlock = checkProfileEligibility({ settings: input.settings, profile: input.profile });
  if (profileBlock) return profileBlock;
  // An artist's Shop is for merchandise. A digital product on a Music profile would be a song-like download sold outside the Music purchase system (its
  // email delivery, access keys and receipts), so it is not offered there: songs and releases are sold only through the Music Store.
  if (input.profile && isMusicProfile(input.profile) && input.product?.product_type === "digital") return "product_unavailable";
  return checkProductEligibility({ product: input.product, profileId: (input.profile as ProfileRow).id, quantity: input.quantity });
}

/** May a payment be started for this EXISTING order right now (settings/profile/currency/amount)? */
export function checkPaymentEligibility(input: {
  settings: CommerceSettings;
  profile: ProfileRow | null;
  order: OrderRow;
}): CheckoutErrorCode | null {
  const { settings, profile, order } = input;
  const gate = platformAndProfileGate(settings, profile);
  if (gate) return gate;
  if (order.currency !== SUPPORTED_CURRENCY || profileCurrency(profile as ProfileRow) !== SUPPORTED_CURRENCY) return "commerce_currency_unsupported";
  if (profile!.id !== order.profile_id) return "order_not_payable";
  if (!isWholeAmount(order.total)) return "payment_amount_invalid";
  return null;
}
