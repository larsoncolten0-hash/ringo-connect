import { createHash } from "crypto";
import { translations, type Locale } from "@/lib/i18n/translations";
import { loadCertificateFacts, type CertificateFacts } from "./facts";
import { fetchArtworkDataUrl } from "./artwork";
import { renderCertificatePng, type CertificateInput } from "./render";

// ADDITIVE: adds the Artist Appreciation Certificate(s) to the music delivery email that the existing delivery engine has already built (src/lib/music/delivery). It is called from
// ONE place, the `send` of buildDeliveryDeps (deps.ts), i.e. only for an email that processDelivery decided to send after the server verified the payment, and it can only ADD:
// attachments (after the MP3s, which are left exactly as they are), a thank-you paragraph in the body, and a suffix on the idempotency key. The subject, recipient, reply-to, MP3
// attachments, secure links, claim / lease / retry logic and the order itself are never touched, and nothing here writes to the database.
//
// It can never make the delivery worse: any failure (database, artwork, rendering, timeout, a body it does not recognise) returns the original input unchanged, so the email goes out
// exactly as it did before this feature existed. The result is deterministic (same order, same bytes), so a retried delivery rebuilds the same attachments and the same key.

export const CERTIFICATE_BUDGET_MS = 5000;

export type SendInput = {
  to: string;
  subject: string;
  html: string;
  replyTo: string | null;
  attachments: { filename: string; content: Buffer }[];
  idempotencyKey: string;
  orderId: string;
};

export interface CertificateDeps {
  loadFacts(orderId: string): Promise<CertificateFacts[]>;
  artwork(coverUrl: string | null): Promise<string | null>;
  render(input: CertificateInput): Promise<Buffer>;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The language of the delivery email (its template writes <html lang="en|fr">); English when it cannot be told. */
export function emailLocale(html: string): Locale {
  return /<html[^>]*\blang="fr"/i.test(html) ? "fr" : "en";
}

/** A safe attachment name: path and header-breaking characters removed, bounded. */
export function certificateFileName(locale: Locale, artist: string, song: string): string {
  const clean = (s: string) => s.replace(/[\\/:*?"<>|\r\n\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  const base = clean(translations[locale].music.certificate.fileName(clean(artist), clean(song))).slice(0, 120).trim() || "Appreciation Certificate";
  return `${base}.png`;
}

/** The thank-you paragraph for one song (the approved wording, English or French). */
export function certificateMessageHtml(locale: Locale, songTitle: string, artistName: string): string {
  const c = translations[locale].music.certificate;
  return (
    `<div style="margin-top:16px;">` +
    `<div>${esc(c.emailThanks(songTitle, artistName))}</div>` +
    `<div style="margin-top:8px;">${esc(c.emailSupport)}</div>` +
    `<div style="margin-top:8px;">${esc(c.emailJourney)}</div>` +
    `</div>`
  );
}

const SEPARATOR = `<tr><td style="border-top:1px solid #E5E7EB;"></td></tr>`;

/** Puts the message block between the email's content and its closing thank-you row. If the template is not the one expected, the body is returned unchanged (the PNGs are still attached). */
export function injectCertificateBlock(html: string, blocksHtml: string): string {
  const at = html.lastIndexOf(SEPARATOR);
  if (at < 0) return html;
  const row = `<tr><td style="padding:0 28px 22px;text-align:center;font-size:14px;color:#374151;line-height:1.6;">${blocksHtml}</td></tr>`;
  return html.slice(0, at) + row + html.slice(at);
}

const sha = (b: Buffer) => createHash("sha1").update(b).digest("hex");

/** Deterministic key suffix for a given set of certificates: the same attachments always give the same key (so a retry is de-duplicated by the provider); no certificate keeps the original key. */
export function certificateKey(baseKey: string, pngs: Buffer[]): string {
  if (pngs.length === 0) return baseKey;
  const fp = sha(Buffer.concat(pngs.map((p) => Buffer.from(sha(p)))));
  return `${baseKey}-c${fp.slice(0, 12)}`.slice(0, 256);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error("certificate_timeout")), ms); })]).finally(() => clearTimeout(timer));
}

async function build(input: SendInput, deps: CertificateDeps): Promise<SendInput | null> {
  const facts = await deps.loadFacts(input.orderId); // [] unless the order is recorded as paid and has songs
  if (facts.length === 0) return null;
  const locale = emailLocale(input.html);

  const made: { fact: CertificateFacts; png: Buffer }[] = [];
  for (const fact of facts) {
    try {
      const artworkDataUrl = await deps.artwork(fact.coverUrl).catch(() => null);
      const png = await deps.render({
        locale,
        artistName: fact.artistName,
        songTitle: fact.songTitle,
        copies: fact.copies,
        tier: fact.tier,
        supporterName: fact.supporterName,
        artworkDataUrl,
      });
      if (png.length > 0) made.push({ fact, png });
    } catch (err) {
      // one certificate failing never stops the others, and never the email
      console.error(`music certificate for order ${input.orderId} song ${fact.songId} failed:`, (err as Error)?.message || err);
    }
  }
  if (made.length === 0) return null;

  const names = new Set(input.attachments.map((a) => a.filename));
  const attachments = [...input.attachments];
  for (const { fact, png } of made) {
    let filename = certificateFileName(locale, fact.artistName, fact.songTitle);
    for (let n = 2; names.has(filename); n++) filename = filename.replace(/( \(\d+\))?\.png$/, ` (${n}).png`);
    names.add(filename);
    attachments.push({ filename, content: png });
  }

  const blocks = made.map(({ fact }) => certificateMessageHtml(locale, fact.songTitle, fact.artistName)).join("");
  return {
    ...input,
    html: injectCertificateBlock(input.html, blocks),
    attachments,
    idempotencyKey: certificateKey(input.idempotencyKey, made.map((m) => m.png)),
  };
}

/** The delivery email's send input with the certificate(s) added, or the input itself, untouched, if there is nothing to add or anything at all goes wrong. Never throws. */
export async function withCertificates<T extends SendInput>(input: T, deps: CertificateDeps, budgetMs: number = CERTIFICATE_BUDGET_MS): Promise<T> {
  try {
    const built = await withTimeout(build(input, deps), budgetMs);
    return built ? ({ ...input, ...built } as T) : input;
  } catch (err) {
    console.error(`music certificate skipped for order ${input.orderId}:`, (err as Error)?.message || err);
    return input;
  }
}

/** The production wiring: the paid order's facts from the database, the cover from this project's own storage, the PNG from the template. */
export function productionCertificateDeps(db: { from: (table: string) => any }): CertificateDeps {
  return {
    loadFacts: (orderId) => loadCertificateFacts(db, orderId),
    artwork: (coverUrl) => fetchArtworkDataUrl(coverUrl),
    render: (input) => renderCertificatePng(input),
  };
}

/** What deps.ts calls: the single entry point. */
export async function withMusicCertificates<T extends SendInput>(db: { from: (table: string) => any }, input: T): Promise<T> {
  return withCertificates(input, productionCertificateDeps(db));
}
