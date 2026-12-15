import { translations, type Locale } from "@/lib/i18n/translations";
import { drawableText } from "@/lib/music/certificate/name";
import type { PromoPayment } from "./eligibility";
import { PAYMENT_NAMES } from "./paymentLogos";
import { formatWhatsappDisplay } from "./phone";
import { PLATFORM_NAMES, type PlatformId } from "./platforms";
import { normalizeTheme, PROMO_THEMES, type PromoTheme } from "./themes";

export { normalizeTheme, PROMO_THEMES };
export type { PromoTheme };

// Everything a promotional flyer says, as plain strings. The drawing (render.tsx) only lays these out; the tests read them directly. Pure.

export type PromoFormat = "square" | "portrait" | "landscape";
export const PROMO_FORMATS: readonly PromoFormat[] = ["square", "portrait", "landscape"];
export const FORMAT_SIZES: Record<PromoFormat, { width: number; height: number }> = {
  square: { width: 1080, height: 1080 },
  portrait: { width: 1080, height: 1920 },
  landscape: { width: 1920, height: 1080 },
};

// The four official promotional categories; each has its own reference-based layout.
export type PromoCategory = "out_now" | "now_available" | "new_music" | "now_playing";
export const PROMO_CATEGORIES: readonly PromoCategory[] = ["out_now", "now_available", "new_music", "now_playing"];
// The theme each category opens with (taken from its reference artwork); the artist can pick any of the twelve.
export const CATEGORY_DEFAULT_THEME: Record<PromoCategory, PromoTheme> = { out_now: "champagne_gold", now_available: "warm_cream", new_music: "rose_pink", now_playing: "midnight_black" };

// External streaming platforms the artist may show. Apple Music is deliberately absent until the correct logo is supplied. Only Out Now and Now Playing may show any; the other two never do.
export const PROMO_PLATFORMS: readonly PlatformId[] = ["spotify", "audiomack", "youtube", "deezer"];
export const PLATFORM_CATEGORIES: readonly PromoCategory[] = ["out_now", "now_playing"];
export const categoryAllowsPlatforms = (category: PromoCategory) => PLATFORM_CATEGORIES.includes(category);

// PRE-SAVE: Ringo Connect has no pre-save feature yet (no release date, no upcoming status, no pre-save sign-up), so the New Music layout NEVER says "pre-save" today. Its banner slot is ready: once the
// feature exists, set this to true and pass `presave: true` for a song that is genuinely an upcoming release (see docs/music-presave-requirements.md).
export const PRESAVE_SUPPORTED = false as boolean;

// The footer is fixed brand text: it is deliberately NOT part of the translations.
export const FOOTER_TITLE = "Powered by Ringo Connect";
export const FOOTER_URL = "www.ringoconnectltd.com";

export type PromoInput = {
  locale: Locale;
  format: PromoFormat;
  category: PromoCategory;
  theme: PromoTheme;
  platforms?: PlatformId[]; // external platforms the artist ticked; only Out Now and Now Playing ever draw them
  presave?: boolean; // reserved for the future pre-save feature: ignored while PRESAVE_SUPPORTED is false
  title: string;
  artist: string;
  coverDataUrl: string | null;
  whatsapp: string | null; // profiles.whatsapp_number as stored; null / unusable = no contact line
  url: string; // the song's absolute public URL: the QR code's content only, never printed on the flyer
  payments: PromoPayment[]; // exactly the methods the song's checkout offers
};

// Shortens at a word boundary when there is one and marks the cut with an ellipsis.
export const clip = (s: string, max: number) => {
  const chars = [...s.trim()];
  if (chars.length <= max) return chars.join("");
  const head = chars.slice(0, max - 1).join("");
  const lastSpace = head.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(max * 0.55) ? head.slice(0, lastSpace) : head;
  return cut.replace(/[\s,;:\-–—&]+$/u, "") + "…";
};

export const normalizeFormat = (v: unknown): PromoFormat => (PROMO_FORMATS as readonly string[]).includes(String(v)) ? (v as PromoFormat) : "square";
export const normalizeCategory = (v: unknown): PromoCategory => (PROMO_CATEGORIES as readonly string[]).includes(String(v)) ? (v as PromoCategory) : "out_now";
export const normalizeLocale = (v: unknown): Locale => (v === "fr" ? "fr" : "en");

/** The platforms that may really be drawn: known ones only, once each, in display order, and none at all for a category that must not show external platforms. Accepts an array or a comma list. */
export const normalizePlatforms = (category: PromoCategory, v: unknown): PlatformId[] => {
  if (!categoryAllowsPlatforms(category)) return [];
  const asked = new Set((Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => String(x).trim().toLowerCase()));
  return PROMO_PLATFORMS.filter((id) => asked.has(id));
};

export function promoModel(p: PromoInput) {
  const c = translations[p.locale].music.promo;
  const category = normalizeCategory(p.category);
  const cat = c.categories[category];
  // only characters the embedded fonts contain are ever drawn (anything else is dropped, so the renderer never looks a glyph up on the network)
  const title = clip(drawableText(p.title), 90);
  const artist = clip(drawableText(p.artist), 60);
  if (!title || !artist) throw new Error("promo_text_not_drawable");
  const whatsapp = formatWhatsappDisplay(p.whatsapp);
  const payments = p.payments.map((id) => ({ id, name: PAYMENT_NAMES[id] }));
  const platforms = normalizePlatforms(category, p.platforms ?? []).map((id) => ({ id, name: PLATFORM_NAMES[id] }));
  // New Music's banner: a pre-save call to action only when the feature exists AND this song is genuinely an upcoming release; otherwise the plain availability line
  const nm = c.categories.new_music;
  const banner = category === "new_music" ? (PRESAVE_SUPPORTED && p.presave === true ? nm.presaveBanner : nm.banner) : null;
  return {
    category,
    headline: cat.headline,
    subline: "subline" in cat ? cat.subline : null,
    barLabel: "barLabel" in cat ? cat.barLabel : null,
    on: "on" in cat ? cat.on : null,
    banner,
    scanLabel: cat.scan,
    platforms, // [] = no external platform is drawn
    title,
    artist,
    contactLabel: c.contactArtist,
    whatsappLabel: c.whatsappLabel,
    whatsapp, // null = no contact line is drawn
    payWith: c.payWith,
    payments, // [] = no payment line is drawn
    footerTitle: FOOTER_TITLE,
    footerUrl: FOOTER_URL,
    letter: ([...title.replace(/[^\p{L}\p{N}]/gu, "")][0] || "M").toUpperCase(),
    hasCover: !!p.coverDataUrl,
  };
}
