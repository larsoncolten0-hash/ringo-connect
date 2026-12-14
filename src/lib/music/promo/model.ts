import { translations, type Locale } from "@/lib/i18n/translations";
import { drawableText } from "@/lib/music/certificate/name";
import type { PromoPayment } from "./eligibility";
import { PAYMENT_NAMES } from "./paymentLogos";
import { formatWhatsappDisplay } from "./phone";
import { displayUrl } from "./urls";

// Everything a promotional flyer says, as plain strings. The drawing (render.tsx) only lays these out; the tests read them directly. Pure.

export type PromoFormat = "square" | "portrait" | "landscape";
export type PromoTheme = "paper" | "indigo";

export const PROMO_FORMATS: readonly PromoFormat[] = ["square", "portrait", "landscape"];
export const PROMO_THEMES: readonly PromoTheme[] = ["paper", "indigo"];
export const PROMO_TAG_COUNT = 4;
export const FORMAT_SIZES: Record<PromoFormat, { width: number; height: number }> = {
  square: { width: 1080, height: 1080 },
  portrait: { width: 1080, height: 1920 },
  landscape: { width: 1920, height: 1080 },
};

// The footer is fixed brand text: it is deliberately NOT part of the translations.
export const FOOTER_TITLE = "Powered by Ringo Connect";
export const FOOTER_URL = "www.ringoconnectltd.com";

export type PromoInput = {
  locale: Locale;
  format: PromoFormat;
  theme: PromoTheme;
  tag: number; // index of the announcement line (0..3)
  title: string;
  artist: string;
  coverDataUrl: string | null;
  whatsapp: string | null; // profiles.whatsapp_number as stored; null / unusable = no contact line
  url: string; // the song's absolute public URL (also the QR code's content)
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

/** ["ringoconnectltd.com/m/<artist>/track/", "<song id>"] */
export const splitUrl = (u: string): [string, string] => {
  const i = u.lastIndexOf("/");
  return i > 0 ? [u.slice(0, i + 1), u.slice(i + 1)] : [u, ""];
};

export const normalizeFormat = (v: unknown): PromoFormat => (PROMO_FORMATS as readonly string[]).includes(String(v)) ? (v as PromoFormat) : "square";
export const normalizeTheme = (v: unknown): PromoTheme => (PROMO_THEMES as readonly string[]).includes(String(v)) ? (v as PromoTheme) : "paper";
export const normalizeTag = (v: unknown): number => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n < PROMO_TAG_COUNT ? n : 0;
};
export const normalizeLocale = (v: unknown): Locale => (v === "fr" ? "fr" : "en");

export function promoModel(p: PromoInput) {
  const c = translations[p.locale].music.promo;
  // only characters the embedded fonts contain are ever drawn (anything else is dropped, so the renderer never looks a glyph up on the network)
  const title = clip(drawableText(p.title), 90);
  const artist = clip(drawableText(p.artist), 60);
  if (!title || !artist) throw new Error("promo_text_not_drawable");
  const whatsapp = formatWhatsappDisplay(p.whatsapp);
  const payments = p.payments.map((id) => ({ id, name: PAYMENT_NAMES[id] }));
  return {
    tag: c.tags[normalizeTag(p.tag)],
    title,
    artist,
    cta: c.cta,
    contactLabel: c.contactArtist,
    whatsappLabel: c.whatsappLabel,
    whatsapp, // null = no contact line is drawn
    scanLabel: c.scanToBuy,
    orOpen: c.orOpen,
    url: displayUrl(p.url),
    urlLines: splitUrl(displayUrl(p.url)), // printed on two lines, breaking before the song's id so the id is never cut
    payWith: c.payWith,
    payments, // [] = no payment line is drawn
    footerTitle: FOOTER_TITLE,
    footerUrl: FOOTER_URL,
    letter: ([...title.replace(/[^\p{L}\p{N}]/gu, "")][0] || "M").toUpperCase(),
    hasCover: !!p.coverDataUrl,
  };
}
