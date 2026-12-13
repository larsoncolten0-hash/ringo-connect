// Supporter category of an Artist Appreciation Certificate. Pure. The input is ALWAYS the verified number of copies of ONE song (counted by the server from
// the paid order's own song rows, see facts.ts); a number from the browser is never used, and a buyer cannot choose or upgrade the category.
//
//   copies  1-2 -> Supporter | 3-4 -> VIP Supporter | 5-9 -> Premium Supporter | 10-49 -> Platinum Supporter | 50+ -> Diamond Supporter

export type SupporterTier = "supporter" | "vip" | "premium" | "platinum" | "diamond";

export const SUPPORTER_TIERS: readonly SupporterTier[] = ["supporter", "vip", "premium", "platinum", "diamond"];

/** The category for a verified copy count; null when there is nothing verified to recognise (not a positive whole number). */
export function supporterTier(copies: unknown): SupporterTier | null {
  if (typeof copies !== "number" || !Number.isFinite(copies)) return null;
  const n = Math.floor(copies);
  if (n < 1) return null;
  if (n <= 2) return "supporter";
  if (n <= 4) return "vip";
  if (n <= 9) return "premium";
  if (n <= 49) return "platinum";
  return "diamond";
}

/** 1..5, used for the small insignia (one diamond per level). */
export function tierLevel(tier: SupporterTier): number {
  return SUPPORTER_TIERS.indexOf(tier) + 1;
}
