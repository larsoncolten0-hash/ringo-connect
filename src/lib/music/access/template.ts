import { translations, type Locale } from "@/lib/i18n/translations";
import { renderReceiptEmail } from "@/lib/email/renderReceiptEmail";
import { UNLOCK_TTL_MINUTES } from "./keys";

// The "access your purchase" email sent by the receipt page's "Email me an access link". Same Ringo-branded shell as the
// receipt email; every string comes from translations.{en,fr}.ts (music.access.*).

export const accessEmailSubject = (locale: Locale, artistName: string): string => translations[locale].music.access.subject(artistName);

export function renderAccessEmail(input: { locale: Locale; artistName: string; url: string }): string {
  const t = translations[input.locale].music.access;
  return renderReceiptEmail({
    heading: t.heading,
    subheading: t.subheading(input.artistName),
    lines: [{ label: t.body }, { label: t.expiry(UNLOCK_TTL_MINUTES) }],
    ctaUrl: input.url,
    ctaLabel: t.button,
    footerNote: t.ignore,
  });
}
