import { ImageResponse } from "next/og";
import { translations, type Locale } from "@/lib/i18n/translations";
import { CERTIFICATE_FONT_BASE64 } from "./fontData";
import { tierLevel, type SupporterTier } from "./ranking";
import { drawableText, RECIPIENT_NAME_MAX } from "./name";

// The Artist Appreciation Certificate: ONE template, rendered to a square PNG (1080 x 1080, 1:1: it shows whole in Instagram, Facebook, WhatsApp, WhatsApp Status and TikTok, and on tall screens it
// sits uncropped on the background) with the renderer that ships inside Next (next/og, i.e. satori + resvg): no AI image service, no browser, no new dependency. Everything drawn comes from the
// arguments, nothing is random and no clock is read, so the same inputs always give byte-identical PNGs (a retried delivery rebuilds the same attachment).
//
// Design: a genuine certificate, not a flyer. Warm paper, Cormorant Garamond display type over a quiet Inter, a framed border. All essential text stays inside a generous safe area (at least 96 px
// from every edge). The recipient's name is the largest element and the artist's name is clearly second; the supporter level is a separate, smaller "FAN STATUS" element and never stands in for the
// name. The five supporter levels share this one renderer; each only applies its own controlled THEME (colour pair + frame variation). The tier comes from the server-side ranking (facts.ts) and the
// theme from the table below: nothing the browser sends can choose either. Private data is never drawn: no phone, email or payment reference is an input.

export const CERTIFICATE_WIDTH = 1080;
export const CERTIFICATE_HEIGHT = 1080;

export type CertificateInput = {
  locale: Locale;
  artistName: string;
  songTitle: string;
  copies: number; // the buyer's verified CUMULATIVE copies of this song (facts.ts)
  tier: SupporterTier;
  recipientName: string | null; // the buyer's name; null = anonymous
};

const PAPER = "#F6F2EA";
const INK = "#17151F";
const MUTED = "#5A5866";
const FOOTER_INK = "#8E8A98";

type Frame = "single" | "double" | "ornate" | "layered" | "faceted";
type Theme = { main: string; bg: string; frame: Frame };

// The five tier themes: the exact approved colour pairs (main colour / supporting background) and one frame variation each.
export const TIER_THEMES: Record<SupporterTier, Theme> = {
  supporter: { main: "#315B49", bg: "#DCE8E2", frame: "single" }, // Sage Green: minimal, clean border
  vip: { main: "#315B8A", bg: "#DCE7F5", frame: "double" }, // Royal Blue: stronger double border, refined corner accents
  premium: { main: "#70418C", bg: "#E9DDF3", frame: "ornate" }, // Amethyst: rounded framing, subtle ornaments
  platinum: { main: "#80613C", bg: "#E8E1D5", frame: "layered" }, // Platinum: layered frame, understated metallic details
  diamond: { main: "#9A6A18", bg: "#F3E5C5", frame: "faceted" }, // Champagne Gold: gold framing, diamond-inspired geometry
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
  const artist = clip(drawableText(p.artistName), 60);
  const song = clip(drawableText(p.songTitle), 100);
  if (!artist || !song) throw new Error("certificate_text_not_drawable");
  const name = p.recipientName ? clip(drawableText(p.recipientName), RECIPIENT_NAME_MAX) : "";
  return {
    brand: c.brand,
    heading: c.heading,
    presentedBy: c.presentedBy,
    artist,
    presentedTo: c.presentedTo,
    // The buyer's own name is the recipient. An anonymous buyer is never shown an empty placeholder, a made-up name or their supporter level: they get a warm generic line instead.
    recipient: name || c.anonymousRecipient,
    recipientIsName: !!name,
    recipientName: name || null,
    recognition: c.recognition,
    song,
    songQuoted: `"${song}"`,
    fanStatusLabel: c.fanStatus,
    // the supporter level, shown separately from the name
    status: c.tiers[p.tier],
    level: tierLevel(p.tier),
    thankYou: c.thankYou,
    supportLine: c.supportLine,
    encouragement: c.encouragement,
    songLabel: c.songTitle,
    copiesLabel: c.copies,
    copies: String(p.copies),
    // the existing footer, unchanged
    footer: `${c.brand}  ·  ringoconnectltd.com`,
  };
}

type Box = { top?: number; left?: number; width?: number; height?: number; bg?: string; border?: string; radius?: number; rotate?: boolean };
// A positioned decoration. Only the properties that are set are passed on (the renderer rejects undefined style values).
function Deco(b: Box) {
  const style: Record<string, string | number> = { display: "flex", position: "absolute" };
  if (b.top !== undefined) style.top = b.top;
  if (b.left !== undefined) style.left = b.left;
  if (b.width !== undefined) style.width = b.width;
  if (b.height !== undefined) style.height = b.height;
  if (b.bg) style.backgroundColor = b.bg;
  if (b.border) style.border = b.border;
  if (b.radius !== undefined) style.borderRadius = b.radius;
  if (b.rotate) style.transform = "rotate(45deg)";
  return <div style={style} />;
}
// A frame line inset from every edge (all four sides set, so it needs no width / height).
function Ring({ inset, w, color, radius, fill }: { inset: number; w: number; color: string; radius: number; fill?: string }) {
  const size = CERTIFICATE_WIDTH - 2 * inset;
  return <Deco top={inset} left={inset} width={size} height={size} border={`${w}px solid ${color}`} radius={radius} bg={fill} />;
}

const MID = CERTIFICATE_WIDTH / 2;
const EDGE = CERTIFICATE_WIDTH - 44; // centre line of the frame band, far side
const CORNERS: Array<[number, number]> = [[44, 44], [EDGE, 44], [44, EDGE], [EDGE, EDGE]];
const SIDES: Array<[number, number]> = [[MID, 44], [MID, EDGE], [44, MID], [EDGE, MID]];
const at = (c: [number, number], size: number) => ({ left: c[0] - size / 2, top: c[1] - size / 2 });

// The frame: a tinted band (the tier's supporting colour) between a main-colour outer line and the paper panel, plus the tier's own variation. Everything sits in the outer 90 px.
function Frame({ theme }: { theme: Theme }) {
  const { main, bg, frame } = theme;
  const radius = frame === "ornate" ? 28 : 0;
  // one full-size positioned layer holding every decoration (positions are then measured from the certificate's own corner, whatever the parent centres)
  return (
    <div style={{ display: "flex", position: "absolute", top: 0, left: 0, width: CERTIFICATE_WIDTH, height: CERTIFICATE_HEIGHT }}>
      <Ring inset={30} w={2} color={main} radius={radius} fill={bg} />
      <Ring inset={58} w={1} color={main} radius={radius ? 18 : 0} fill={PAPER} />
      {frame !== "single" ? <Ring inset={frame === "layered" ? 66 : 68} w={frame === "layered" ? 2 : 1} color={main} radius={radius ? 12 : 0} /> : null}
      {frame === "layered" ? <Ring inset={75} w={1} color={main} radius={0} /> : null}
      {frame === "double" ? CORNERS.map((c, i) => <Deco key={i} {...at(c, 14)} width={14} height={14} bg={main} />) : null}
      {frame === "ornate"
        ? CORNERS.map((c, i) => <Deco key={i} {...at(c, 24)} width={24} height={24} bg={PAPER} border={`2px solid ${main}`} radius={12} />)
        : null}
      {frame === "ornate"
        ? [-18, 0, 18].flatMap((dx) => [44, EDGE].map((y) => <Deco key={`${dx}-${y}`} {...at([MID + dx, y], 6)} width={6} height={6} bg={main} radius={3} />))
        : null}
      {frame === "layered" ? SIDES.map((c, i) => <Deco key={i} {...at(c, 12)} width={12} height={12} bg={main} rotate />) : null}
      {frame === "faceted"
        ? CORNERS.map((c, i) => (
            <div key={i} style={{ display: "flex" }}>
              <Deco {...at(c, 26)} width={26} height={26} bg={main} rotate />
              <Deco {...at(c, 10)} width={10} height={10} bg={PAPER} rotate />
            </div>
          ))
        : null}
      {frame === "faceted" ? SIDES.map((c, i) => <Deco key={i} {...at(c, 14)} width={14} height={14} bg={main} rotate />) : null}
    </div>
  );
}

function Certificate(p: CertificateInput) {
  const m = certificateModel(p);
  const theme = TIER_THEMES[p.tier];
  const SERIF = "Cormorant, Inter";
  const nameLen = [...m.recipient].length;
  const nameSize = m.recipientIsName ? sizeFor(nameLen, [[12, 96], [18, 80], [26, 64], [36, 54]], 46) : 60;
  const artistSize = sizeFor([...m.artist].length, [[16, 58], [26, 48], [36, 40]], 34);
  const songSize = sizeFor([...m.song].length, [[20, 44], [34, 38], [50, 32]], 28);
  const centre = { display: "flex", justifyContent: "center", textAlign: "center" } as const;

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: CERTIFICATE_WIDTH, height: CERTIFICATE_HEIGHT, backgroundColor: PAPER, color: INK, fontFamily: "Inter", position: "relative" }}>
      <Frame theme={theme} />

      {/* everything below stays inside the safe area: at least 120 px from the sides, 96 px above, 132 px below (the footer sits in the bottom band) */}
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "space-between", width: "100%", height: "100%", padding: "100px 120px 140px" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          <div style={{ display: "flex", fontSize: 20, fontWeight: 600, letterSpacing: 10, color: theme.main }}>{m.brand}</div>
          <div style={{ ...centre, marginTop: 14, fontFamily: SERIF, fontWeight: 600, fontSize: 44, letterSpacing: 4, lineHeight: 1.05, whiteSpace: "nowrap", color: theme.main }}>{m.heading}</div>
          <div style={{ display: "flex", marginTop: 14, width: 84, height: 2, backgroundColor: theme.main }} />
        </div>

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          <div style={{ display: "flex", fontSize: 21, letterSpacing: 3, color: MUTED }}>{m.presentedBy}</div>
          <div style={{ ...centre, marginTop: 4, fontFamily: SERIF, fontWeight: 600, fontSize: artistSize, lineHeight: 1.08, color: INK }}>{m.artist}</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          <div style={{ ...centre, fontSize: 22, color: MUTED }}>{m.presentedTo}</div>
          <div style={{ ...centre, marginTop: 6, fontFamily: SERIF, fontWeight: 600, fontSize: nameSize, lineHeight: 1.04, color: m.recipientIsName ? INK : theme.main }}>{m.recipient}</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          <div style={{ ...centre, fontSize: 22, color: MUTED }}>{m.recognition}</div>
          <div style={{ ...centre, marginTop: 4, fontFamily: SERIF, fontWeight: 600, fontSize: songSize, lineHeight: 1.1, color: INK }}>{m.songQuoted}</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", padding: "10px 40px 12px", borderRadius: 14, backgroundColor: theme.bg, border: `1px solid ${theme.main}` }}>
          <div style={{ display: "flex", fontSize: 17, fontWeight: 600, letterSpacing: 6, color: theme.main }}>{m.fanStatusLabel}</div>
          <div style={{ ...centre, marginTop: 2, fontSize: 30, fontWeight: 600, letterSpacing: 1, color: theme.main }}>{m.status}</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          <div style={{ display: "flex", fontFamily: SERIF, fontWeight: 600, fontSize: 40, letterSpacing: 8, lineHeight: 1, color: theme.main }}>{m.thankYou}</div>
          <div style={{ ...centre, marginTop: 6, fontFamily: SERIF, fontWeight: 600, fontSize: 28, lineHeight: 1.15, color: INK }}>{m.supportLine}</div>
          <div style={{ ...centre, marginTop: 6, maxWidth: p.locale === "fr" ? 700 : 800, fontSize: 21, lineHeight: 1.35, color: MUTED }}>{m.encouragement}</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          <div style={{ display: "flex", justifyContent: "center", alignItems: "center", fontSize: 22, color: MUTED }}>
            <div style={{ display: "flex" }}>{`${m.songLabel}:`}</div>
            <div style={{ display: "flex", marginLeft: 8, maxWidth: 600, textAlign: "center", fontWeight: 600, color: INK }}>{m.song}</div>
          </div>
          <div style={{ display: "flex", justifyContent: "center", alignItems: "center", marginTop: 4, fontSize: 22, color: MUTED }}>
            <div style={{ display: "flex" }}>{`${m.copiesLabel}:`}</div>
            <div style={{ display: "flex", marginLeft: 8, fontWeight: 600, color: INK }}>{m.copies}</div>
          </div>
        </div>
      </div>

      <div style={{ display: "flex", position: "absolute", bottom: 84, fontSize: 17, letterSpacing: 5, color: FOOTER_INK }}>{m.footer}</div>
    </div>
  );
}

/** The certificate as PNG bytes. Throws if rendering fails (callers guard it; see attach.ts). */
export async function renderCertificatePng(input: CertificateInput): Promise<Buffer> {
  const response = new ImageResponse(<Certificate {...input} />, { width: CERTIFICATE_WIDTH, height: CERTIFICATE_HEIGHT, fonts: fonts() });
  return Buffer.from(await response.arrayBuffer());
}
