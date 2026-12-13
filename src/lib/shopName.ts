// The artist's own name for their independent shop (profiles.shop_name, supabase/migrations/2027-01-19c_music_shop_name.sql). Pure.
// Empty or missing means "Merch", the category default, so no existing profile changes. The server validates with sanitizeShopName before saving;
// displayShopName also cleans what it reads, so a value written some other way can never render control characters or an over-long title.

export const DEFAULT_SHOP_NAME = "Merch";
export const SHOP_NAME_MAX = 40;

// C0/C1 controls, zero-width and bidirectional-override characters, line and paragraph separators: nothing a shop title should ever contain.
const RANGES: Array<[number, number]> = [[0x00, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x2064], [0xfeff, 0xfeff]];
const hex = (n: number) => String.fromCharCode(92) + "u" + n.toString(16).padStart(4, "0");
const UNSAFE = new RegExp("[" + RANGES.map(([a, b]) => hex(a) + "-" + hex(b)).join("") + "]", "g");

export type ShopNameResult = { ok: true; value: string | null } | { ok: false; error: "too_long" | "invalid" };

/** Trim, drop unsafe characters, collapse whitespace. Blank means "use the default" (null). Over-long input is rejected, never silently cut. */
export function sanitizeShopName(input: unknown): ShopNameResult {
  if (input === null || input === undefined) return { ok: true, value: null };
  if (typeof input !== "string") return { ok: false, error: "invalid" };
  const cleaned = input.replace(UNSAFE, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return { ok: true, value: null };
  if ([...cleaned].length > SHOP_NAME_MAX) return { ok: false, error: "too_long" };
  // Angle brackets have no place in a title and would only ever be markup.
  if (/[<>]/.test(cleaned)) return { ok: false, error: "invalid" };
  return { ok: true, value: cleaned };
}

/** What to show for a profile's shop: the artist's own name, else "Merch". */
export function displayShopName(profile: { shop_name?: string | null } | null | undefined, fallback: string = DEFAULT_SHOP_NAME): string {
  const r = sanitizeShopName(profile?.shop_name ?? null);
  return r.ok && r.value ? r.value : fallback;
}
