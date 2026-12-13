import { ImageResponse } from "next/og";
import { translations, type Locale } from "@/lib/i18n/translations";
import { CERTIFICATE_FONT_BASE64 } from "./fontData";
import { tierLevel, type SupporterTier } from "./ranking";
import { drawableText } from "./name";

// The Artist Appreciation Certificate: ONE template, rendered to a portrait PNG (1080 x 1920, the shape WhatsApp Status, Instagram Stories and Facebook Stories use) with the
// renderer that ships inside Next (next/og, i.e. satori + resvg): no AI image service, no browser, no new dependency. Everything drawn comes from the arguments, nothing is random
// and no clock is read, so the same inputs always give byte-identical PNGs (a retried delivery rebuilds the same attachment).
//
// Design: minimalist luxury. Off-white paper, one hairline frame, serif display type (Cormorant Garamond) over a quiet sans (Inter), generous whitespace, Ringo indigo as the
// accent, a thin gold rule, and no icons or effects. The five supporter levels share the layout; only the accent colour, the rule colour and a small row of diamonds differ.
// Private data is never drawn: no phone, email or payment reference is ever an input here.

export const CERTIFICATE_WIDTH = 1080;
export const CERTIFICATE_HEIGHT = 1920;

export type CertificateInput = {
  locale: Locale;
  artistName: string;
  songTitle: string;
  copies: number;
  tier: SupporterTier;
  supporterName: string | null; // null = anonymous
  artworkDataUrl: string | null; // a data: URL from artwork.ts, or null
};

const PAPER = "#F6F2EA";
const INK = "#17151F";
const MUTED = "#5A5866";
const GOLD = "#B08D4A";
const GOLD_DEEP = "#8A6B2F";
const HAIRLINE = "#D9CFBD";

const TIER_STYLE: Record<SupporterTier, { accent: string; rule: string; mark: string }> = {
  supporter: { accent: "#3F3D9B", rule: HAIRLINE, mark: "#3F3D9B" },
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

function Rule({ color, width = 96 }: { color: string; width?: number }) {
  return <div style={{ display: "flex", width, height: 2, backgroundColor: color }} />;
}

/** Exactly what the certificate says, as plain strings (the drawing below only lays these out). Pure: used by the tests to prove the content without reading pixels. */
export function certificateModel(p: CertificateInput) {
  const c = translations[p.locale].music.certificate;
  // Only characters the embedded fonts contain are ever drawn (anything else is dropped); a certificate whose artist or song has nothing drawable left is not made (the caller skips it).
  const artist = clip(drawableText(p.artistName), 44);
  const song = clip(drawableText(p.songTitle), 46);
  if (!artist || !song) throw new Error("certificate_text_not_drawable");
  const supporter = p.supporterName ? clip(drawableText(p.supporterName), 40) : "";
  return {
    brand: c.brand,
    artist,
    thankYou: c.thankYou,
    thanksFor: c.thanksFor(artist),
    supportLine: c.supportLine,
    details: c.details,
    songLabel: c.song,
    song,
    copiesLabel: c.copies,
    copies: String(p.copies),
    supporterName: supporter || null,
    status: c.tiers[p.tier].toUpperCase(),
    level: tierLevel(p.tier),
    hasArtwork: !!p.artworkDataUrl,
  };
}

function Certificate(p: CertificateInput) {
  const m = certificateModel(p);
  const look = TIER_STYLE[p.tier];
  const artist = m.artist;
  const song = m.song;
  const name = m.supporterName;
  const status = m.status;
  const initial = [...(m.song || m.artist || "R")][0].toUpperCase();
  const ART = 520;

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: CERTIFICATE_WIDTH, height: CERTIFICATE_HEIGHT, backgroundColor: PAPER, color: INK, fontFamily: "Inter", position: "relative" }}>
      {/* one hairline frame */}
      <div style={{ display: "flex", position: "absolute", top: 40, left: 40, right: 40, bottom: 40, border: `1.5px solid ${GOLD}` }} />

      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "space-between", width: "100%", height: "100%", paddingTop: 112, paddingBottom: 168 }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
        <div style={{ display: "flex", fontSize: 22, fontWeight: 600, letterSpacing: 10, color: look.accent }}>{m.brand}</div>

        <div style={{ display: "flex", justifyContent: "center", textAlign: "center", marginTop: 44, padding: "0 90px", fontFamily: "Cormorant, Inter", fontWeight: 600, fontSize: sizeFor([...artist].length, [[12, 92], [20, 76], [30, 60]], 48), lineHeight: 1.05, letterSpacing: 1 }}>{artist}</div>

        <div style={{ display: "flex", marginTop: 34 }}><Rule color={look.rule} /></div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
        {/* the song's own artwork, matted; without artwork a quiet typographic initial, never a made-up picture */}
        <div style={{ display: "flex", padding: 14, backgroundColor: "#FFFFFF", border: `1px solid ${HAIRLINE}` }}>
          {p.artworkDataUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={p.artworkDataUrl} width={ART} height={ART} style={{ display: "flex", width: ART, height: ART, objectFit: "cover" }} />
          ) : (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: ART, height: ART, backgroundColor: "#ECE9F6", color: look.accent, fontFamily: "Cormorant, Inter", fontWeight: 600, fontSize: 220 }}>{initial}</div>
          )}
        </div>

        <div style={{ display: "flex", marginTop: 62, fontFamily: "Cormorant, Inter", fontWeight: 600, fontSize: 112, letterSpacing: 8, color: look.accent, lineHeight: 1 }}>{m.thankYou}</div>

        <div style={{ display: "flex", justifyContent: "center", textAlign: "center", marginTop: 26, padding: "0 110px", fontSize: 27, lineHeight: 1.45, color: MUTED }}>{m.thanksFor}</div>
        <div style={{ display: "flex", justifyContent: "center", textAlign: "center", marginTop: 12, padding: "0 100px", fontFamily: "Cormorant, Inter", fontWeight: 600, fontSize: 46, lineHeight: 1.15, color: INK }}>{m.supportLine}</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
        <div style={{ display: "flex" }}><Rule color={look.rule} /></div>

        <div style={{ display: "flex", marginTop: 40, fontSize: 18, fontWeight: 600, letterSpacing: 8, color: GOLD_DEEP }}>{m.details}</div>
        <div style={{ display: "flex", flexDirection: "column", width: 700, marginTop: 24 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", paddingBottom: 14, borderBottom: `1px solid ${HAIRLINE}` }}>
            <div style={{ display: "flex", fontSize: 23, color: MUTED }}>{m.songLabel}</div>
            <div style={{ display: "flex", justifyContent: "flex-end", textAlign: "right", maxWidth: 480, fontSize: 28, fontWeight: 600, color: INK }}>{song}</div>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", paddingTop: 14 }}>
            <div style={{ display: "flex", fontSize: 23, color: MUTED }}>{m.copiesLabel}</div>
            <div style={{ display: "flex", fontSize: 28, fontWeight: 600, color: INK }}>{m.copies}</div>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", marginTop: 54 }}>
          {name ? (
            <div style={{ display: "flex", justifyContent: "center", textAlign: "center", padding: "0 90px", fontFamily: "Cormorant, Inter", fontWeight: 600, fontSize: sizeFor([...name].length, [[10, 88], [18, 72], [28, 58]], 46), lineHeight: 1.05, color: INK }}>{name}</div>
          ) : null}
          <div style={{ display: "flex", marginTop: name ? 22 : 0, marginBottom: 18 }}>
            {Array.from({ length: tierLevel(p.tier) }).map((_, i) => (
              <div key={i} style={{ display: "flex", width: 13, height: 13, margin: "0 7px", backgroundColor: look.mark, transform: "rotate(45deg)" }} />
            ))}
          </div>
          <div style={{ display: "flex", fontSize: name ? 24 : 32, fontWeight: 600, letterSpacing: 9, color: look.accent }}>{status}</div>
        </div>
        </div>
      </div>

      <div style={{ display: "flex", position: "absolute", bottom: 78, fontSize: 17, letterSpacing: 5, color: "#8E8A98" }}>{`${m.brand}  ·  ringoconnectltd.com`}</div>
    </div>
  );
}

/** The certificate as PNG bytes. Throws if rendering fails (callers guard it; see attach.ts). */
export async function renderCertificatePng(input: CertificateInput): Promise<Buffer> {
  const response = new ImageResponse(<Certificate {...input} />, { width: CERTIFICATE_WIDTH, height: CERTIFICATE_HEIGHT, fonts: fonts() });
  return Buffer.from(await response.arrayBuffer());
}
