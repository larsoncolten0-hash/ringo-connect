import { translations, type Locale } from "@/lib/i18n/translations";
import { emailLogoImg } from "@/lib/email/emailLogo";
import { DELIVERY_TOKEN_TTL_DAYS } from "./token";
import type { AttachmentMode } from "./plan";

// The "your music is ready" email. Same Ringo-branded shell as the receipt emails (renderReceiptEmail) but its
// own layout — a purchase delivery has per-track download buttons rather than receipt line items. Every string
// comes from translations.{en,fr}.ts (music.delivery.*) so English and French stay in step.

export type DeliveryEmailTrack = { id: string; title: string; url: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function deliverySubject(locale: Locale, firstTitle: string, extraTitles: number): string {
  const t = translations[locale].music.delivery;
  return t.subject(extraTitles > 0 ? `${firstTitle} (+${extraTitles})` : firstTitle);
}

export function renderMusicDeliveryEmail(input: {
  locale: Locale;
  artistName: string;
  tracks: DeliveryEmailTrack[];
  mode: AttachmentMode;
}): string {
  const t = translations[input.locale].music.delivery;
  const { tracks, mode } = input;

  const note =
    mode === "attached" ? (tracks.length > 1 ? t.attachedPluralNote : t.attachedNote) : mode === "partial" ? t.partialNote : t.linkOnlyNote;

  const titles = tracks
    .map((tr) => `<div style="font-size:16px;font-weight:700;color:#111827;margin-top:6px;">${esc(tr.title)}</div>`)
    .join("");

  // One track: the single primary button, exactly like the spec's mock-up. Several: one button per track.
  const buttons =
    tracks.length === 1
      ? `<div style="margin-top:22px;text-align:center;"><a href="${esc(tracks[0].url)}" style="display:inline-block;background-color:#4F46E5;color:#FFFFFF;font-size:14px;font-weight:600;padding:11px 22px;border-radius:9999px;text-decoration:none;">${esc(t.downloadButton)}</a></div>`
      : tracks
          .map(
            (tr) =>
              `<div style="margin-top:10px;text-align:center;"><a href="${esc(tr.url)}" style="display:inline-block;background-color:#4F46E5;color:#FFFFFF;font-size:13px;font-weight:600;padding:10px 18px;border-radius:9999px;text-decoration:none;">${esc(t.downloadTrack(tr.title))}</a></div>`
          )
          .join("");

  return `<!doctype html>
<html lang="${input.locale}">
  <body style="margin:0;padding:0;background-color:#F3F4F6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F3F4F6;padding:24px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background-color:#FFFFFF;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="padding:28px 28px 20px;text-align:center;">
                ${emailLogoImg("margin:0 auto 14px;")}
                <div style="font-size:11px;letter-spacing:2px;font-weight:700;color:#6B7280;">RINGO CONNECT</div>
                <div style="font-size:20px;font-weight:700;color:#111827;margin-top:10px;">${esc(t.heading)}</div>
              </td>
            </tr>
            <tr><td style="border-top:1px solid #E5E7EB;"></td></tr>
            <tr>
              <td style="padding:22px 28px;text-align:center;font-size:14px;color:#374151;line-height:1.6;">
                <div>${esc(t.youPurchased)}</div>
                ${titles}
                <div style="margin-top:6px;color:#6B7280;">${esc(t.byArtist(input.artistName))}</div>
                <div style="margin-top:18px;">${esc(note)}</div>
                <div style="margin-top:4px;">${esc(t.enjoyNote)}</div>
                ${buttons}
                <div style="margin-top:18px;font-size:12px;color:#9CA3AF;">${esc(t.linkNote(DELIVERY_TOKEN_TTL_DAYS))}</div>
              </td>
            </tr>
            <tr><td style="border-top:1px solid #E5E7EB;"></td></tr>
            <tr>
              <td style="padding:16px 28px 22px;text-align:center;">
                <div style="font-size:13px;color:#374151;">${esc(t.thanks)}</div>
                <div style="font-size:11px;color:#9CA3AF;margin-top:8px;">${esc(t.footer)}</div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

/** A safe attachment / download filename: "Artist - Title.mp3" with path and header-breaking characters removed. */
export function mp3FileName(artist: string, title: string): string {
  const clean = (s: string) => s.replace(/[\\/:*?"<>|\r\n\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  const base = [clean(artist), clean(title)].filter(Boolean).join(" - ").slice(0, 120) || "song";
  return `${base}.mp3`;
}
