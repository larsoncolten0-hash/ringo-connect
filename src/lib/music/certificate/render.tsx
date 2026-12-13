import { ImageResponse } from "next/og";
import { translations, type Locale } from "@/lib/i18n/translations";
import { CERTIFICATE_FONT_BASE64 } from "./fontData";
import { tierLevel, type SupporterTier } from "./ranking";
import { drawableText } from "./name";

// The Artist Appreciation Certificate: ONE template, rendered to a landscape PNG (1920 x 1080, 16:9: it displays whole in WhatsApp, Instagram and Facebook posts and on screens, and prints
// cleanly on A4 / Letter landscape) with the renderer that ships inside Next (next/og, i.e. satori + resvg): no AI image service, no browser, no new dependency. Everything drawn comes from the
// arguments, nothing is random and no clock is read, so the same inputs always give byte-identical PNGs (a retried delivery rebuilds the same attachment).
//
// Design: a genuine certificate, not a flyer. Warm paper, a double hairline frame (gold outside, soft indigo inside) with four small gilt corner marks, Cormorant Garamond display type over a quiet
// Inter, Ringo indigo as the accent and gold only as a thin rule. The recipient's name is the largest element, the artist's name is clearly second. No artwork, no icons, no effects. The five
// supporter levels share one layout; only the accent colour, the rule colour and a row of 1-5 small diamonds differ. Private data is never drawn: no phone, email or payment reference is an input.

export const CERTIFICATE_WIDTH = 1920;
export const CERTIFICATE_HEIGHT = 1080;

export type CertificateInput = {
  locale: Locale;
  artistName: string;
  songTitle: string;
  copies: number; // the buyer's verified CUMULATIVE copies of this song (facts.ts)
  tier: SupporterTier;
  supporterName: string | null; // null = anonymous
};

const PAPER = "#F6F2EA";
const INK = "#17151F";
const MUTED = "#5A5866";
const GOLD = "#B08D4A";
const GOLD_DEEP = "#8A6B2F";
const HAIRLINE = "#D9CFBD";
const FRAME_INNER = "#C9C4E4";

const TIER_STYLE: Record<SupporterTier, { accent: string; rule: string; mark: string }> = {
  supporter: { accent: "#3F3D9B", rule: GOLD, mark: "#3F3D9B" },
  vip: { accent: "#3B3490", rule: GOLD, mark: GOLD },
  premium: { accent: "#2A2672", rule: GOLD, mark: GOLD },
  platinum: { accent: "#565C73", rule: "#9AA0B4", mark: "#8D93A8" },
  diamond: { accent: "#14121C", rule: GOLD, mark: GOLD },
};

// Shortens at a word boundary when there is one (never mid-word unless a single word is longer than the limit) and marks the cut with an ellipsis.
const clip = (s: string, max: number) => {
  const chars = [...s.trim()];
  if (chars.length <= max) return chars.join("");
  const head = chars.slice(0, max - 1).join("");
  const lastSpace = head.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(max * 0.55) ? head.slice(0, lastSpace) : head;
  return cut.replace(/[\s,;:\-–—&]+$/u, "") + "…";
};
const sizeFor = (len: number, steps: Array<[number, number]>, fallback: number) => {
  for (const [max, size] of steps) if (len <= max) return size;
  return fallback;
};

let fontCache: { name: string; data: ArrayBuffer; weight: 400 | 600; style: "normal" }[] | null = null;
function fonts() {
  if (!fontCache) {
    const ab = (b64: string) => {
      const buf = Buffer.from(b64, "base64");
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    };
    fontCache = [
      { name: "Cormorant", data: ab(CERTIFICATE_FONT_BASE64.cormorantSemiBold), weight: 600, style: "normal" },
      { name: "Inter", data: ab(CERTIFICATE_FONT_BASE64.interRegular), weight: 400, style: "normal" },
      { name: "Inter", data: ab(CERTIFICATE_FONT_BASE64.interSemiBold), weight: 600, style: "normal" },
    ];
  }
  return fontCache;
}

/** Exactly what the certificate says, as plain strings (the drawing below only lays these out). Pure: used by the tests to prove the content without reading pixels. */
export function certificateModel(p: CertificateInput) {
  const c = translations[p.locale].music.certificate;
  // Only characters the embedded fonts contain are ever drawn (anything else is dropped); a certificate whose artist or song has nothing drawable left is not made (the caller skips it).
  const artist = clip(drawableText(p.artistName), 44);
  const song = clip(drawableText(p.songTitle), 46);
  if (!artist || !song) throw new Error("certificate_text_not_drawable");
  const supporter = p.supporterName ? clip(drawableText(p.supporterName), 40) : "";
  const status = c.tiers[p.tier];
  return {
    brand: c.brand,
    heading: c.heading,
    presentedBy: c.presentedBy,
    artist,
    presentedTo: c.presentedTo,
    // A named buyer is the recipient. An anonymous one is never shown an empty placeholder: the recipient line is their supporter level ("VIP Supporter"), which is true and reads naturally.
    recipient: supporter || status,
    recipientIsName: !!supporter,
    supporterName: supporter || null,
    messageOne: c.messageOne,
    messageTwo: c.messageTwo,
    thankYou: c.thankYou,
    supportLine: c.supportLine,
    songLabel: c.songTitle,
    song,
    copiesLabel: c.copies,
    copies: String(p.copies),
    status: status.toUpperCase(),
    level: tierLevel(p.tier),
    // the existing footer, unchanged
    footer: `${c.brand}  ·  ringoconnectltd.com`,
  };
}

function Rule({ color, width = 96 }: { color: string; width?: number }) {
  return <div style={{ display: "flex", width, height: 2, backgroundColor: color }} />;
}

function Corner({ top, left, right, bottom, color }: { top?: number; left?: number; right?: number; bottom?: number; color: string }) {
  // only the positions that are set (the renderer does not accept undefined style values)
  const place = Object.fromEntries(Object.entries({ top, left, right, bottom }).filter(([, v]) => v !== undefined)) as Record<string, number>;
  return <div style={{ display: "flex", position: "absolute", ...place, width: 14, height: 14, backgroundColor: color, transform: "rotate(45deg)" }} />;
}

function Certificate(p: CertificateInput) {
  const m = certificateModel(p);
  const look = TIER_STYLE[p.tier];
  const SERIF = "Cormorant, Inter";
  const recipientSize = m.recipientIsName ? sizeFor([...m.recipient].length, [[12, 124], [20, 104], [28, 82], [34, 68]], 56) : 100;
  const artistSize = sizeFor([...m.artist].length, [[16, 66], [28, 56], [38, 46]], 40);

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: CERTIFICATE_WIDTH, height: CERTIFICATE_HEIGHT, backgroundColor: PAPER, color: INK, fontFamily: "Inter", position: "relative" }}>
      {/* the certificate frame: gold outside, a soft indigo hairline inside, four small gilt corner marks */}
      <div style={{ display: "flex", position: "absolute", top: 36, left: 36, right: 36, bottom: 36, border: `2px solid ${GOLD}` }} />
      <div style={{ display: "flex", position: "absolute", top: 56, left: 56, right: 56, bottom: 56, border: `1px solid ${FRAME_INNER}` }} />
      <Corner top={49} left={49} color={GOLD} />
      <Corner top={49} right={49} color={GOLD} />
      <Corner bottom={49} left={49} color={GOLD} />
      <Corner bottom={49} right={49} color={GOLD} />

      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "space-between", width: "100%", height: "100%", paddingTop: 100, paddingBottom: 156 }}>
        {/* branding, title, the artist who presents it */}
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          <div style={{ display: "flex", fontSize: 22, fontWeight: 600, letterSpacing: 12, color: look.accent }}>{m.brand}</div>
          <div style={{ display: "flex", justifyContent: "center", textAlign: "center", marginTop: 26, fontFamily: SERIF, fontWeight: 600, fontSize: 72, letterSpacing: 9, lineHeight: 1, color: look.accent }}>{m.heading}</div>
          <div style={{ display: "flex", marginTop: 26 }}><Rule color={look.rule} /></div>
          <div style={{ display: "flex", marginTop: 22, fontSize: 22, letterSpacing: 4, color: MUTED }}>{m.presentedBy}</div>
          <div style={{ display: "flex", justifyContent: "center", textAlign: "center", marginTop: 8, padding: "0 140px", fontFamily: SERIF, fontWeight: 600, fontSize: artistSize, lineHeight: 1.05, letterSpacing: 1, color: INK }}>{m.artist}</div>
        </div>

        {/* the recipient: the largest element on the page */}
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          <div style={{ display: "flex", fontSize: 24, color: MUTED }}>{m.presentedTo}</div>
          <div style={{ display: "flex", justifyContent: "center", textAlign: "center", marginTop: 8, padding: "0 120px", fontFamily: SERIF, fontWeight: 600, fontSize: recipientSize, lineHeight: 1.04, color: m.recipientIsName ? INK : look.accent }}>{m.recipient}</div>
          <div style={{ display: "flex", marginTop: 30 }}><Rule color={look.rule} width={420} /></div>
          <div style={{ display: "flex", alignItems: "center", marginTop: 20 }}>
            {Array.from({ length: m.level }).map((_, i) => (
              <div key={i} style={{ display: "flex", width: 12, height: 12, margin: "0 7px", backgroundColor: look.mark, transform: "rotate(45deg)" }} />
            ))}
            {m.recipientIsName ? <div style={{ display: "flex", marginLeft: 22, fontSize: 21, fontWeight: 600, letterSpacing: 9, color: look.accent }}>{m.status}</div> : null}
          </div>
        </div>

        {/* the message and the thank-you */}
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          <div style={{ display: "flex", justifyContent: "center", textAlign: "center", maxWidth: 1560, fontSize: 22, lineHeight: 1.55, color: MUTED }}>{m.messageOne}</div>
          <div style={{ display: "flex", justifyContent: "center", textAlign: "center", maxWidth: 1560, marginTop: 6, fontSize: 22, lineHeight: 1.55, color: MUTED }}>{m.messageTwo}</div>
          <div style={{ display: "flex", marginTop: 26, fontFamily: SERIF, fontWeight: 600, fontSize: 54, letterSpacing: 10, lineHeight: 1, color: look.accent }}>{m.thankYou}</div>
          <div style={{ display: "flex", justifyContent: "center", textAlign: "center", marginTop: 10, fontFamily: SERIF, fontWeight: 600, fontSize: 34, lineHeight: 1.15, color: INK }}>{m.supportLine}</div>
        </div>

        {/* the verified purchase details */}
        <div style={{ display: "flex", justifyContent: "center", alignItems: "baseline", paddingTop: 20, borderTop: `1px solid ${HAIRLINE}` }}>
          <div style={{ display: "flex", alignItems: "baseline" }}>
            <div style={{ display: "flex", fontSize: 22, color: MUTED }}>{`${m.songLabel}:`}</div>
            <div style={{ display: "flex", marginLeft: 12, fontSize: 28, fontWeight: 600, color: INK }}>{m.song}</div>
          </div>
          <div style={{ display: "flex", width: 1, height: 26, margin: "0 44px", backgroundColor: HAIRLINE }} />
          <div style={{ display: "flex", alignItems: "baseline" }}>
            <div style={{ display: "flex", fontSize: 22, color: MUTED }}>{`${m.copiesLabel}:`}</div>
            <div style={{ display: "flex", marginLeft: 12, fontSize: 28, fontWeight: 600, color: INK }}>{m.copies}</div>
          </div>
        </div>
      </div>

      <div style={{ display: "flex", position: "absolute", bottom: 78, fontSize: 17, letterSpacing: 5, color: "#8E8A98" }}>{m.footer}</div>
    </div>
  );
}

/** The certificate as PNG bytes. Throws if rendering fails (callers guard it; see attach.ts). */
export async function renderCertificatePng(input: CertificateInput): Promise<Buffer> {
  const response = new ImageResponse(<Certificate {...input} />, { width: CERTIFICATE_WIDTH, height: CERTIFICATE_HEIGHT, fonts: fonts() });
  return Buffer.from(await response.arrayBuffer());
}
