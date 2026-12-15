import { ImageResponse } from "next/og";
import type { ReactNode } from "react";
import { CERTIFICATE_FONT_BASE64 } from "@/lib/music/certificate/fontData";
import { PROMO_FONT_BASE64 } from "./fontData";
import { FORMAT_SIZES, promoModel, type PromoFormat, type PromoInput } from "./model";
import { PAYMENT_LOGOS } from "./paymentLogos";
import { PLATFORM_NAMED, type PlatformId } from "./platforms";
import { PLATFORM_LOGOS, RINGO_LOGO } from "./platformLogos";
import { qrAsset, type QrAsset } from "./qr";
import { THEME_LOOKS, normalizeTheme, type ThemeLook } from "./themes";

// The Ringo Music Promo Studio flyer, rendered to a PNG with the renderer that ships inside Next (next/og, i.e. satori + resvg). No AI image service, no browser, no new dependency.
//
// FOUR categories, each built on its own reference artwork and kept apart on purpose:
//   out_now        golden poster: huge "OUT NOW!!!", the cover with a tilted phone player over it, a "Available Now" bar of platform logos
//   now_available  studio backdrop: the cover with a CD sliding out, "NOW AVAILABLE", "BUY NOW ON RINGO CONNECT" and ONLY the MTN / Orange Money logos
//   new_music      blush poster: "NEW MUSIC ALERT", the cover with a vinyl record, a big banner (pre-save ready, see model.ts) and "On Ringo Connect"
//   now_playing    cinematic night: glowing "NOW PLAYING", a big phone with a lock-screen player showing the song
// The artist's colour theme only recolours them; the composition never changes. Each is laid out three ways (square 1080x1080, portrait 1080x1920, landscape 1920x1080).
// The song link is NEVER printed: the QR code (generated locally, on a white plate with its own quiet zone) is the way in. Everything drawn comes from the arguments (no clock, no randomness).

const BRAND = "Montserrat, Inter";
const BODY = "Inter";

let fontCache: { name: string; data: ArrayBuffer; weight: 400 | 600 | 800; style: "normal" }[] | null = null;
function fonts() {
  if (!fontCache) {
    const ab = (b64: string) => {
      const buf = Buffer.from(b64, "base64");
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    };
    fontCache = [
      { name: "Montserrat", data: ab(PROMO_FONT_BASE64.montserratExtraBold), weight: 800, style: "normal" },
      { name: "Inter", data: ab(CERTIFICATE_FONT_BASE64.interRegular), weight: 400, style: "normal" },
      { name: "Inter", data: ab(CERTIFICATE_FONT_BASE64.interSemiBold), weight: 600, style: "normal" },
    ];
  }
  return fontCache;
}

type M = ReturnType<typeof promoModel>;
type Ctx = { m: M; look: ThemeLook; f: PromoFormat; W: number; H: number; pad: number; u: number; cover: string | null; qr: QrAsset };

// the same layout number, three ways
const pick = <T,>(c: Ctx, square: T, portrait: T, landscape: T): T => (c.f === "square" ? square : c.f === "portrait" ? portrait : landscape);
const sc = (c: Ctx, n: number) => Math.round(n * c.u);

/** Largest font size (up to base) at which `text` fits `maxW`; capitals in Montserrat ExtraBold average a bit under 0.8em. */
const fit = (text: string, maxW: number, base: number, ratio = 0.78, spacing = 0) => {
  const n = Math.max(1, [...text].length);
  return Math.max(24, Math.min(base, Math.floor(maxW / (n * ratio + spacing))));
};

const text = (style: Record<string, unknown>, children: ReactNode) => <div style={{ display: "flex", ...style }}>{children}</div>;

// ---------------------------------------------------------------- shared pieces

function CoverArt({ c, size, radius = 0, shadow = true }: { c: Ctx; size: number; radius?: number; shadow?: boolean }) {
  const { look, m } = c;
  const box = { display: "flex", width: size, height: size, borderRadius: radius, overflow: "hidden", boxShadow: shadow ? "0 14px 22px rgba(0,0,0,0.30)" : "none" };
  return c.cover ? (
    <div style={box}>
      <img src={c.cover} width={size} height={size} style={{ width: size, height: size, objectFit: "cover" }} />
    </div>
  ) : (
    <div style={{ ...box, alignItems: "center", justifyContent: "center", backgroundImage: `linear-gradient(150deg, ${look.stageFrom} 0%, ${look.stageTo} 100%)`, color: "#FFFFFF", fontFamily: BRAND, fontWeight: 800, fontSize: Math.round(size * 0.52) }}>
      {m.letter}
    </div>
  );
}

// a white chip holding one official mark, in its own colours and proportions
function Chip({ h, children }: { h: number; children: ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: h, padding: `0 ${Math.round(h * 0.36)}px`, borderRadius: Math.round(h * 0.28), backgroundColor: "#FFFFFF", marginRight: 12, marginTop: 8, marginBottom: 8 }}>
      {children}
    </div>
  );
}

function RingoChip({ h }: { h: number }) {
  const lh = Math.round(h * 0.52);
  const lw = Math.round((lh * RINGO_LOGO.width) / RINGO_LOGO.height);
  return (
    <Chip h={h}>
      <img src={RINGO_LOGO.src} width={lw} height={lh} style={{ width: lw, height: lh }} />
    </Chip>
  );
}

function PlatformChip({ id, name, h }: { id: PlatformId; name: string; h: number }) {
  const logo = PLATFORM_LOGOS[id];
  const lh = Math.round(h * (PLATFORM_NAMED[id] ? 0.6 : id === "audiomack" ? 0.74 : 0.5));
  const lw = Math.round((lh * logo.width) / logo.height);
  return (
    <Chip h={h}>
      <img src={logo.src} width={lw} height={lh} style={{ width: lw, height: lh }} />
      {PLATFORM_NAMED[id] ? <div style={{ display: "flex", marginLeft: Math.round(h * 0.16), fontFamily: BODY, fontWeight: 600, fontSize: Math.round(h * 0.4), color: "#111111", whiteSpace: "nowrap" }}>{name}</div> : null}
    </Chip>
  );
}

// Ringo Connect (always) + the platforms the artist ticked (only for the categories allowed to show them)
function Chips({ c, h, justify = "center", withRingo = true }: { c: Ctx; h: number; justify?: "center" | "flex-start"; withRingo?: boolean }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: justify }}>
      {withRingo ? <RingoChip h={h} /> : null}
      {c.m.platforms.map((p) => (
        <PlatformChip key={p.id} id={p.id} name={p.name} h={h} />
      ))}
    </div>
  );
}

// MTN / Orange Money: the official files, each on its own backdrop (never recoloured); an icon-only file is printed with its name
function PaymentTiles({ c, h }: { c: Ctx; h: number }) {
  const { m } = c;
  if (m.payments.length === 0) return null;
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", flexWrap: "wrap" }}>
      {m.payments.map((p) => {
        const logo = PAYMENT_LOGOS[p.id];
        const lw = logo ? Math.round((h * logo.width) / logo.height) : 0;
        return (
          <div key={p.id} style={{ display: "flex", alignItems: "center", height: h, marginRight: 14, marginTop: 6, marginBottom: 6, borderRadius: Math.round(h * 0.2), overflow: "hidden", backgroundColor: logo ? logo.background || "#FFFFFF" : "#FFFFFF" }}>
            {logo ? <img src={logo.src} width={lw} height={h} style={{ width: lw, height: h }} /> : <div style={{ display: "flex", padding: `0 ${Math.round(h * 0.4)}px`, fontFamily: BODY, fontWeight: 600, fontSize: Math.round(h * 0.34), color: "#111111" }}>{p.name}</div>}
            {logo && logo.withName ? <div style={{ display: "flex", padding: `0 ${Math.round(h * 0.34)}px 0 ${Math.round(h * 0.05)}px`, fontFamily: BODY, fontWeight: 600, fontSize: Math.round(h * 0.3), color: "#111111", whiteSpace: "nowrap" }}>{p.name}</div> : null}
          </div>
        );
      })}
    </div>
  );
}

const qrBlockWidth = (c: Ctx) => Math.max(c.qr.size, 250);

// the QR code on its white plate (the quiet zone is part of the image) with its label
function QrBlock({ c, label = true, align = "center", width, labelColor }: { c: Ctx; label?: boolean; align?: "center" | "flex-start"; width?: number; labelColor?: string }) {
  const { qr, look, m } = c;
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: align, width: width ?? qrBlockWidth(c) }}>
      <div style={{ display: "flex", width: qr.size, height: qr.size, borderRadius: 18, backgroundColor: "#FFFFFF" }}>
        <img src={qr.dataUrl} width={qr.size} height={qr.size} style={{ width: qr.size, height: qr.size, borderRadius: 18 }} />
      </div>
      {label ? text({ marginTop: 12, textAlign: "center", justifyContent: "center", fontFamily: BRAND, fontWeight: 800, fontSize: 21, letterSpacing: 0.5, color: labelColor ?? look.ink, textTransform: "uppercase" }, m.scanLabel) : null}
    </div>
  );
}

function Contact({ c, color }: { c: Ctx; color: string }) {
  const { m } = c;
  if (!m.whatsapp) return null;
  return text({ fontFamily: BODY, fontWeight: 600, fontSize: pick(c, 24, 28, 24), color, whiteSpace: "nowrap", marginBottom: 6 }, `${m.contactLabel}  ·  ${m.whatsappLabel} ${m.whatsapp}`);
}

function Footer({ c, color }: { c: Ctx; color: string }) {
  const { m } = c;
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", color }}>
      <div style={{ display: "flex", fontFamily: BODY, fontSize: pick(c, 20, 26, 22), fontWeight: 600, letterSpacing: 1 }}>{m.footerTitle}</div>
      <div style={{ display: "flex", marginTop: 2, fontFamily: BODY, fontSize: pick(c, 18, 24, 20), letterSpacing: 1 }}>{m.footerUrl}</div>
    </div>
  );
}

// title and artist, for the categories whose reference artwork carries them on the cover
function Credit({ c, color, sub }: { c: Ctx; color: string; sub: string }) {
  const left = c.f === "landscape";
  const { m } = c;
  const w = c.W - c.pad * 2;
  const t = fit(m.title.toUpperCase(), w, pick(c, 40, 46, 44), 0.8);
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: left ? "flex-start" : "center", maxWidth: left ? 840 : w, marginTop: left ? 26 : 0 }}>
      {text({ fontFamily: BRAND, fontWeight: 800, fontSize: left ? Math.min(t, 40) : t, color, textAlign: left ? "left" : "center", justifyContent: left ? "flex-start" : "center", lineHeight: 1.1 }, m.title.toUpperCase())}
      {text({ marginTop: 6, fontFamily: BODY, fontWeight: 600, fontSize: pick(c, 24, 32, 28), letterSpacing: 3, color: sub, textTransform: "uppercase", textAlign: left ? "left" : "center", justifyContent: left ? "flex-start" : "center" }, m.artist)}
    </div>
  );
}

// ---------------------------------------------------------------- device drawings

// skip-back / skip-forward as real vector shapes (two triangles each), so they stay crisp at any size
function Skip({ dir, size, color }: { dir: "back" | "next"; size: number; color: string }) {
  const w = Math.round(size * 0.62), h = Math.round(size * 0.4);
  const points = dir === "next" ? ["0,0 11,6 0,12", "11,0 22,6 11,12"] : ["22,0 11,6 22,12", "11,0 0,6 11,12"];
  return (
    <svg width={w} height={h} viewBox="0 0 22 12" style={{ display: "flex" }}>
      {points.map((pt) => (
        <polygon key={pt} points={pt} fill={color} />
      ))}
    </svg>
  );
}

function Controls({ size, color, bg }: { size: number; color: string; bg: string }) {
  const bar = Math.max(4, Math.round(size * 0.14));
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
      <Skip dir="back" size={size} color={color} />
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: size, height: size, borderRadius: size, backgroundColor: color }}>
        <div style={{ display: "flex", width: bar, height: Math.round(size * 0.42), backgroundColor: bg, marginRight: bar }} />
        <div style={{ display: "flex", width: bar, height: Math.round(size * 0.42), backgroundColor: bg }} />
      </div>
      <Skip dir="next" size={size} color={color} />
    </div>
  );
}

function Progress({ w, color, track, fill = 0.32 }: { w: number; color: string; track: string; fill?: number }) {
  return (
    <div style={{ display: "flex", width: w, height: 6, borderRadius: 6, backgroundColor: track }}>
      <div style={{ display: "flex", width: Math.round(w * fill), height: 6, borderRadius: 6, backgroundColor: color }} />
    </div>
  );
}

// ---------------------------------------------------------------- OUT NOW

function OutNowArt({ c }: { c: Ctx }) {
  const { look, m } = c;
  const cover = sc(c, 440), pw = sc(c, 282), ph = sc(c, 520);
  const total = cover + Math.round(pw * 0.55);
  const inner = pw - 28;
  const tsz = fit(m.title, inner - 8, 26, 0.62);
  return (
    <div style={{ display: "flex", position: "relative", width: total, height: Math.max(cover, ph + sc(c, 30)) }}>
      <div style={{ display: "flex", position: "absolute", left: 0, top: sc(c, 20) }}>
        <CoverArt c={c} size={cover} />
      </div>
      <div style={{ display: "flex", position: "absolute", left: cover - Math.round(pw * 0.45), top: 0, width: pw, height: ph, transform: "rotate(8deg)", borderRadius: 46, backgroundColor: look.device, padding: 12 }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: "100%", height: "100%", borderRadius: 36, backgroundColor: "#FFFFFF", overflow: "hidden", padding: "14px 14px 0" }}>
          <div style={{ display: "flex", width: 74, height: 16, borderRadius: 12, backgroundColor: look.device, marginBottom: 14 }} />
          <CoverArt c={c} size={inner - 4} radius={8} shadow={false} />
          <div style={{ display: "flex", flexDirection: "column", alignSelf: "flex-start", marginTop: 14, marginLeft: 4, maxWidth: inner }}>
            {text({ fontFamily: BODY, fontWeight: 600, fontSize: tsz, color: "#111111", whiteSpace: "nowrap" }, m.title)}
            {text({ fontFamily: BODY, fontSize: 18, color: "#666666", marginTop: 2, whiteSpace: "nowrap" }, m.artist)}
          </div>
          <div style={{ display: "flex", marginTop: 14 }}>
            <Progress w={inner - 8} color="#111111" track="#D9D9D9" />
          </div>
          <div style={{ display: "flex", width: inner - 28, marginTop: 20 }}>
            <Controls size={52} color="#111111" bg="#FFFFFF" />
          </div>
        </div>
      </div>
    </div>
  );
}

function OutNowHead({ c }: { c: Ctx }) {
  const { m, look } = c;
  const w = c.W - c.pad * 2 - (c.f === "landscape" ? 80 : 0);
  return text({ fontFamily: BRAND, fontWeight: 800, fontSize: fit(m.headline, w, pick(c, 128, 150, 150)), color: look.ink, justifyContent: pick<"center" | "flex-start">(c, "center", "center", "flex-start"), whiteSpace: "nowrap", letterSpacing: -2 }, m.headline);
}

function OutNowBar({ c, width }: { c: Ctx; width: number }) {
  const { look, m } = c;
  const h = pick(c, 54, 72, 56);
  return (
    <div style={{ display: "flex", position: "relative", width, flexDirection: "column", alignItems: "center", border: `3px solid ${look.ink}`, borderRadius: 52, padding: `${Math.round(h * 0.78)}px 22px 14px` }}>
      <div style={{ display: "flex", position: "absolute", top: -30, left: 0, right: 0, justifyContent: "center" }}>
        <div style={{ display: "flex", padding: "9px 40px", borderRadius: 999, backgroundColor: look.plate, color: look.plateInk, fontFamily: BRAND, fontWeight: 800, fontSize: 30, whiteSpace: "nowrap" }}>{m.barLabel}</div>
      </div>
      <Chips c={c} h={h} />
    </div>
  );
}

// ---------------------------------------------------------------- NOW AVAILABLE

function NowAvailableArt({ c }: { c: Ctx }) {
  const { look } = c;
  const cover = sc(c, 420), disc = cover, ringA = disc - 70, ringB = disc - 140;
  const total = cover + Math.round(disc * 0.5);
  const ring = (d: number) => ({ display: "flex" as const, position: "absolute" as const, left: Math.round((disc - d) / 2), top: Math.round((disc - d) / 2), width: d, height: d, borderRadius: d, border: "1.5px solid rgba(255,255,255,0.10)" });
  const label = Math.round(disc * 0.34), hole = Math.round(disc * 0.09);
  return (
    <div style={{ display: "flex", position: "relative", width: total, height: cover }}>
      <div style={{ display: "flex", position: "absolute", left: Math.round(cover * 0.5), top: 0, width: disc, height: disc, borderRadius: disc, backgroundColor: look.device }}>
        <div style={ring(ringA)} />
        <div style={ring(ringB)} />
        <div style={{ display: "flex", position: "absolute", left: Math.round((disc - label) / 2), top: Math.round((disc - label) / 2), width: label, height: label, borderRadius: label, backgroundColor: look.bg, alignItems: "center", justifyContent: "center" }}>
          <div style={{ display: "flex", width: hole, height: hole, borderRadius: hole, backgroundColor: look.device }} />
        </div>
      </div>
      <div style={{ display: "flex", position: "absolute", left: 0, top: 0 }}>
        <CoverArt c={c} size={cover} />
      </div>
    </div>
  );
}

function NowAvailableHead({ c }: { c: Ctx }) {
  const { m, look } = c;
  const w = c.W - c.pad * 2 - (c.f === "landscape" ? 80 : 0);
  const justify = pick<"center" | "flex-start">(c, "center", "center", "flex-start");
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: justify }}>
      {text({ fontFamily: BRAND, fontWeight: 800, fontSize: fit(m.headline, w, pick(c, 104, 112, 118), 0.8, 2), color: look.ink, whiteSpace: "nowrap", letterSpacing: 1 }, m.headline)}
      {text({ marginTop: 8, fontFamily: BODY, fontWeight: 600, fontSize: fit(m.subline || "", w, pick(c, 34, 38, 40), 0.72, 8), letterSpacing: 8, color: look.ink, whiteSpace: "nowrap", textTransform: "uppercase" }, m.subline)}
    </div>
  );
}

// ---------------------------------------------------------------- NEW MUSIC

function NewMusicArt({ c }: { c: Ctx }) {
  const { look } = c;
  const cover = sc(c, 440), rec = cover;
  const total = cover + Math.round(rec * 0.5);
  const grooves = [16, 34, 52, 70, 88, 106].map((inset) => rec - inset * 2);
  const label = Math.round(rec * 0.42), hole = Math.round(rec * 0.04);
  return (
    <div style={{ display: "flex", position: "relative", width: total, height: cover }}>
      <div style={{ display: "flex", position: "absolute", left: Math.round(cover * 0.5), top: 0, width: rec, height: rec, borderRadius: rec, backgroundColor: "#0C0C0E" }}>
        {grooves.map((d) => (
          <div key={d} style={{ display: "flex", position: "absolute", left: Math.round((rec - d) / 2), top: Math.round((rec - d) / 2), width: d, height: d, borderRadius: d, border: "2px solid rgba(255,255,255,0.07)" }} />
        ))}
        <div style={{ display: "flex", position: "absolute", left: Math.round((rec - label) / 2), top: Math.round((rec - label) / 2), width: label, height: label, borderRadius: label, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: look.device }}>
          {c.cover ? <img src={c.cover} width={label} height={label} style={{ width: label, height: label, objectFit: "cover" }} /> : <div style={{ display: "flex", fontFamily: BRAND, fontWeight: 800, fontSize: Math.round(label * 0.5), color: "#FFFFFF" }}>{c.m.letter}</div>}
        </div>
        <div style={{ display: "flex", position: "absolute", left: Math.round((rec - hole) / 2), top: Math.round((rec - hole) / 2), width: hole, height: hole, borderRadius: hole, backgroundColor: look.bg }} />
      </div>
      <div style={{ display: "flex", position: "absolute", left: 0, top: 0 }}>
        <CoverArt c={c} size={cover} />
      </div>
    </div>
  );
}

function NewMusicHead({ c }: { c: Ctx }) {
  const { m, look } = c;
  return text({ fontFamily: BRAND, fontWeight: 800, fontSize: pick(c, 40, 58, 50), letterSpacing: 2, color: look.ink, justifyContent: pick<"center" | "flex-start">(c, "center", "center", "flex-start"), whiteSpace: "nowrap" }, m.headline);
}

// the big banner: the plain availability line today; the same slot carries "PRE-SAVE ON RINGO CONNECT" once a real pre-save exists (model.ts decides)
function NewMusicBanner({ c, width }: { c: Ctx; width: number }) {
  const { m, look } = c;
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width, padding: "16px 0", backgroundColor: look.plate, color: look.plateInk, fontFamily: BRAND, fontWeight: 800, fontSize: fit(m.banner || "", width - 40, pick(c, 62, 74, 64), 0.8), whiteSpace: "nowrap" }}>{m.banner}</div>
      <div style={{ display: "flex", alignItems: "center", marginTop: 10 }}>
        {text({ fontFamily: "Inter", fontWeight: 600, fontSize: 30, color: look.ink, marginRight: 14, letterSpacing: 1 }, m.on)}
        <RingoChip h={pick(c, 56, 70, 56)} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- NOW PLAYING

function NowPlayingHead({ c }: { c: Ctx }) {
  const { m } = c;
  const words = m.headline.split(" ");
  const w = (c.f === "landscape" ? 900 : c.W - c.pad * 2);
  const longest = Math.max(...words.map((x) => [...x].length));
  const size = fit("X".repeat(longest), w, pick(c, 150, 170, 170), 0.8);
  const justify = pick<"center" | "flex-start">(c, "center", "center", "flex-start");
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: justify }}>
      {words.map((word, i) => (
        <div key={i} style={{ display: "flex", fontFamily: BRAND, fontWeight: 800, fontSize: size, lineHeight: 0.96, color: "#FFF6DA", letterSpacing: -2, whiteSpace: "nowrap" }}>
          {word}
        </div>
      ))}
      {text({ marginTop: 18, fontFamily: BODY, fontWeight: 600, fontSize: pick(c, 26, 30, 30), letterSpacing: 5, color: c.look.glow === "#FFFFFF" ? "#FFFFFF" : "#FFE9A8", textTransform: "uppercase", whiteSpace: "nowrap" }, m.subline)}
    </div>
  );
}

function NowPlayingPhone({ c }: { c: Ctx }) {
  const { m, look } = c;
  const w = pick(c, 640, 700, 700), h = pick(c, 560, 760, 880);
  const wi = w - 56;
  const cv = Math.round(wi * 0.18);
  const bars = [10, 22, 34, 18, 40, 26, 14, 30, 20, 36, 12, 24];
  const tsz = fit(m.title, wi * 0.5, 34, 0.6);
  return (
    <div style={{ display: "flex", position: "relative", width: w, height: h, overflow: "hidden", borderTopLeftRadius: 96, borderTopRightRadius: 96, backgroundColor: "#24242A", padding: "12px 12px 0" }}>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: "100%", height: "100%", borderTopLeftRadius: 86, borderTopRightRadius: 86, backgroundImage: "linear-gradient(180deg, #E8E8EC 0%, #9A9AA4 100%)", padding: "30px 0 0" }}>
        <div style={{ display: "flex", flexDirection: "column", width: wi, borderRadius: 44, backgroundColor: "#0B0B0E", padding: "28px 30px 26px" }}>
          <div style={{ display: "flex", alignItems: "center", width: "100%" }}>
            <CoverArt c={c} size={cv} radius={14} shadow={false} />
            <div style={{ display: "flex", flexDirection: "column", marginLeft: 18, flexGrow: 1, flexShrink: 1 }}>
              {text({ fontFamily: BRAND, fontWeight: 800, fontSize: tsz, color: "#FFFFFF", whiteSpace: "nowrap" }, m.title)}
              {text({ marginTop: 2, fontFamily: BODY, fontSize: 24, color: "#B5B5BE", whiteSpace: "nowrap" }, m.artist)}
            </div>
            <div style={{ display: "flex", alignItems: "center", marginLeft: 16 }}>
              {bars.map((b, i) => (
                <div key={i} style={{ display: "flex", width: 4, height: b, borderRadius: 4, backgroundColor: "#C9C9D2", marginRight: 4 }} />
              ))}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", marginTop: 26 }}>
            {text({ fontFamily: BODY, fontSize: 20, color: "#B5B5BE", marginRight: 14 }, "1:43")}
            <Progress w={wi - 60 - 150} color="#E9E9EE" track="#4A4A52" fill={0.62} />
            {text({ fontFamily: BODY, fontSize: 20, color: "#B5B5BE", marginLeft: 14 }, "-0:43")}
          </div>
          <div style={{ display: "flex", width: "100%", marginTop: 22, padding: "0 30px" }}>
            <Controls size={64} color="#FFFFFF" bg="#0B0B0E" />
          </div>
        </div>
        {/* soft app-icon shapes under the player, as on a real lock screen */}
        <div style={{ display: "flex", marginTop: 40 }}>
          {[0, 1, 2].map((i) => (
            <div key={i} style={{ display: "flex", width: 112, height: 112, borderRadius: 28, backgroundColor: "rgba(255,255,255,0.32)", marginRight: i === 2 ? 0 : 36 }} />
          ))}
        </div>
      </div>
      <div style={{ display: "flex", position: "absolute", left: 0, right: 0, bottom: 0, height: Math.round(h * 0.4), backgroundImage: `linear-gradient(180deg, rgba(0,0,0,0) 0%, ${look.stageTo} 100%)` }} />
    </div>
  );
}

// ---------------------------------------------------------------- frames

// Now Playing is always a dark stage, so its small text is always light (the theme's own dark ink would vanish on it)
const STAGE_TEXT = "#E8E8EE";

const bgFor = (c: Ctx) => {
  const { look, m } = c;
  if (m.category === "now_playing") return { backgroundColor: look.stageTo, backgroundImage: `radial-gradient(ellipse at 50% 20%, rgba(255,205,110,0.30) 0%, rgba(0,0,0,0) 52%), radial-gradient(circle at 78% 18%, ${look.glow}66 0%, rgba(0,0,0,0) 45%), radial-gradient(circle at 12% 8%, ${look.glow}33 0%, rgba(0,0,0,0) 40%), linear-gradient(180deg, ${look.stageFrom} 0%, ${look.stageTo} 100%)` };
  if (m.category === "now_available") return { backgroundColor: look.bg, backgroundImage: "linear-gradient(180deg, rgba(255,255,255,0.14) 0%, rgba(255,255,255,0) 40%, rgba(0,0,0,0.12) 100%)" };
  if (m.category === "new_music") return { backgroundColor: look.bg, backgroundImage: "linear-gradient(180deg, rgba(255,255,255,0.10) 0%, rgba(0,0,0,0.06) 100%)" };
  return { backgroundColor: look.bg };
};

function ColumnFrame({ c, head, art, info, tail }: { c: Ctx; head: ReactNode; art: ReactNode; info: ReactNode; tail?: ReactNode }) {
  const { look } = c;
  const top = pick(c, 46, 120, 0), bottom = pick(c, 34, 80, 0);
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "space-between", position: "absolute", left: 0, top: 0, width: c.W, height: c.H, padding: `${top}px ${c.pad}px ${bottom}px` }}>
      {head}
      {art}
      {tail}
      {info}
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
        <Contact c={c} color={look.sub} />
        <Footer c={c} color={look.sub} />
      </div>
    </div>
  );
}

function SplitFrame({ c, head, art, info, tail }: { c: Ctx; head: ReactNode; art: ReactNode; info: ReactNode; tail?: ReactNode }) {
  const { look } = c;
  const leftW = 900;
  return (
    <div style={{ display: "flex", position: "absolute", left: 0, top: 0, width: c.W, height: c.H }}>
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: leftW, height: c.H, padding: `64px 0 44px ${c.pad}px` }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
          {head}
          {tail}
        </div>
        {info}
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
          <Contact c={c} color={look.sub} />
          <Footer c={c} color={look.sub} />
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: c.W - leftW, height: c.H }}>{art}</div>
    </div>
  );
}

// how big the artwork is drawn: each category has its own proportions, so the square (the tightest) is tuned per category
const artScale = (category: string, f: PromoFormat) => {
  if (f === "portrait") return category === "now_playing" ? 1.1 : 1.45;
  if (f === "landscape") return 1.05;
  return category === "out_now" ? 0.8 : category === "now_available" ? 0.9 : category === "new_music" ? 0.86 : 1;
};

function Flyer({ input, qr, cover }: { input: PromoInput; qr: QrAsset; cover: string | null }) {
  const m = promoModel(input);
  const look = THEME_LOOKS[normalizeTheme(input.theme)];
  const { width: W, height: H } = FORMAT_SIZES[input.format];
  const f = input.format;
  const c: Ctx = { m, look, f, W, H, pad: f === "landscape" ? 80 : 60, u: artScale(input.category, f), cover, qr };
  const land = f === "landscape";
  const inner = W - c.pad * 2;
  const Frame = land ? SplitFrame : ColumnFrame;
  const root = { display: "flex", position: "relative" as const, width: W, height: H, overflow: "hidden", fontFamily: BODY, ...bgFor(c) };

  if (m.category === "out_now") {
    const barW = land ? 640 : inner - qrBlockWidth(c) - 24;
    return (
      <div style={root}>
        <Frame
          c={c}
          head={<OutNowHead c={c} />}
          art={<OutNowArt c={c} />}
          info={
            <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", width: land ? 840 : inner, paddingTop: 30, paddingBottom: pick(c, 22, 0, 0) }}>
              <OutNowBar c={c} width={barW} />
              <QrBlock c={c} />
            </div>
          }
        />
      </div>
    );
  }

  if (m.category === "now_available") {
    return (
      <div style={root}>
        <Frame
          c={c}
          head={<NowAvailableHead c={c} />}
          art={<NowAvailableArt c={c} />}
          tail={<Credit c={c} color={look.ink} sub={look.sub} />}
          info={
            <div style={{ display: "flex", alignItems: "center", justifyContent: land ? "space-between" : "center", width: land ? 840 : inner }}>
              <div style={{ display: "flex", flexDirection: "column", alignItems: land ? "flex-start" : "center", marginRight: 30 }}>
                <div style={{ display: "flex", marginBottom: 6 }}>
                  <RingoChip h={pick(c, 60, 78, 60)} />
                </div>
                <PaymentTiles c={c} h={pick(c, 60, 78, 60)} />
              </div>
              <QrBlock c={c} />
            </div>
          }
        />
      </div>
    );
  }

  if (m.category === "new_music") {
    const bw = land ? 840 : inner;
    return (
      <div style={root}>
        <Frame
          c={c}
          head={<NewMusicHead c={c} />}
          art={<NewMusicArt c={c} />}
          tail={<Credit c={c} color={look.ink} sub={look.sub} />}
          info={
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: bw }}>
              <NewMusicBanner c={c} width={bw - qrBlockWidth(c) - 24} />
              <QrBlock c={c} />
            </div>
          }
        />
      </div>
    );
  }

  // now_playing: the phone rises from the bottom edge; the QR plate sits over the lock screen's lower half
  return (
    <div style={root}>
      {land ? (
        <div style={{ display: "flex", position: "absolute", left: 0, top: 0, width: W, height: H }}>
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: 960, height: H, padding: `64px 0 44px ${c.pad}px` }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
              <NowPlayingHead c={c} />
              <div style={{ display: "flex", marginTop: 22 }}>
                <Chips c={c} h={58} justify="flex-start" />
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "flex-end" }}>
              <QrBlock c={c} labelColor={STAGE_TEXT} />
            </div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
              <Contact c={c} color={STAGE_TEXT} />
              <Footer c={c} color={STAGE_TEXT} />
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "center", width: W - 960, height: H, paddingTop: 80 }}>
            <NowPlayingPhone c={c} />
          </div>
        </div>
      ) : (
        <>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", position: "absolute", left: 0, top: pick(c, 40, 120, 0), width: W }}>
            <NowPlayingHead c={c} />
            <div style={{ display: "flex", marginTop: 20, maxWidth: inner, justifyContent: "center" }}>
              <Chips c={c} h={pick(c, 54, 60, 58)} />
            </div>
          </div>
          <div style={{ display: "flex", position: "absolute", left: 0, bottom: 0, width: W, justifyContent: "center" }}>
            <NowPlayingPhone c={c} />
          </div>
          <div style={{ display: "flex", position: "absolute", left: f === "square" ? W - c.qr.size - 36 : Math.round((W - c.qr.size) / 2), ...(f === "square" ? { bottom: 70 } : { top: 700 }) }}>
            <QrBlock c={c} width={c.qr.size} labelColor={STAGE_TEXT} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", position: "absolute", left: 0, bottom: pick(c, 30, 70, 0), width: W }}>
            <Contact c={c} color={STAGE_TEXT} />
            <Footer c={c} color={STAGE_TEXT} />
          </div>
        </>
      )}
    </div>
  );
}

const QR_TARGET: Record<PromoFormat, number> = { square: 210, portrait: 290, landscape: 250 };
// Now Playing's square keeps the code beside the lock screen, so it is a little smaller there
const qrTarget = (category: string, f: PromoFormat) => (category === "now_playing" && f === "square" ? 176 : QR_TARGET[f]);

/** The flyer as PNG bytes, at the format's exact size. Throws if the text is undrawable or rendering fails (the caller turns that into a clean error). */
export async function renderPromoPng(input: PromoInput): Promise<Buffer> {
  promoModel(input); // validates the text before any work is done
  const qr = await qrAsset(input.url, qrTarget(input.category, input.format));
  const { width, height } = FORMAT_SIZES[input.format];
  const response = new ImageResponse(<Flyer input={input} qr={qr} cover={input.coverDataUrl} />, { width, height, fonts: fonts() });
  return Buffer.from(await response.arrayBuffer());
}
