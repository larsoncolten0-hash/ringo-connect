import { ImageResponse } from "next/og";
import { CERTIFICATE_FONT_BASE64 } from "@/lib/music/certificate/fontData";
import { FORMAT_SIZES, promoModel, type PromoFormat, type PromoInput, type PromoTheme } from "./model";
import { PAYMENT_LOGOS } from "./paymentLogos";
import { qrAsset, type QrAsset } from "./qr";

// The Ringo Music Promo Studio flyer: ONE design system rendered to a PNG in three adapted layouts (square 1080x1080, portrait 1080x1920, landscape 1920x1080), with the renderer that ships inside
// Next (next/og, i.e. satori + resvg). No AI image service, no browser, no new dependency; the same OFL fonts the certificate already embeds. Everything drawn comes from the arguments (no clock, no
// randomness), so the same song gives the same flyer.
//
// Design: the artist's cover is the hero. Warm paper (or deep Ringo indigo), the cover set on an offset indigo block, the song title in a classic display serif, a strong "buy" bar, a QR code on
// a white plate with its own quiet zone, the artist's WhatsApp number, the payment methods the checkout really offers, and a quiet two-line footer. NO Ringo Connect branding at the top.

type Look = { bg: string; ink: string; muted: string; accent: string; onAccent: string; chipBg: string; chipBorder: string; frame: string; block: string; tagBg: string; tagInk: string; tileBg: string; tileInk: string };
const LOOKS: Record<PromoTheme, Look> = {
  paper: { bg: "#F6F2EA", ink: "#17151F", muted: "#5A5866", accent: "#4F46E5", onAccent: "#FFFFFF", chipBg: "#FFFFFF", chipBorder: "#D9D2C2", frame: "rgba(79,70,229,0.30)", block: "#4F46E5", tagBg: "#4F46E5", tagInk: "#FFFFFF", tileBg: "linear-gradient(150deg, #4F46E5 0%, #2B2790 100%)", tileInk: "#F6F2EA" },
  indigo: { bg: "linear-gradient(155deg, #4F46E5 0%, #2B2790 100%)", ink: "#FFFFFF", muted: "rgba(255,255,255,0.80)", accent: "#F6F2EA", onAccent: "#2B2790", chipBg: "rgba(255,255,255,0.14)", chipBorder: "rgba(255,255,255,0.40)", frame: "rgba(255,255,255,0.32)", block: "#F6F2EA", tagBg: "#F6F2EA", tagInk: "#2B2790", tileBg: "linear-gradient(150deg, #FFFFFF 0%, #DDD6C6 100%)", tileInk: "#2B2790" },
};

const SERIF = "Cormorant, Inter";

// All the numbers that differ per format, so the three layouts share every component.
type Spec = {
  pad: number; padTop: number; padBottom: number;
  tagSize: number; cover: number; block: number;
  titleSteps: Array<[number, number]>; titleMin: number; artistSize: number;
  ctaW: number; ctaH: number; ctaSize: number;
  qr: number; infoSize: number; urlSize: number; chipSize: number; logoH: number;
  footerA: number; footerB: number; gap: number;
};
const SPECS: Record<PromoFormat, Spec> = {
  square: { pad: 70, padTop: 48, padBottom: 62, tagSize: 22, cover: 350, block: 16, titleSteps: [[16, 66], [26, 56], [40, 46]], titleMin: 40, artistSize: 27, ctaW: 900, ctaH: 72, ctaSize: 30, qr: 200, infoSize: 22, urlSize: 19, chipSize: 19, logoH: 48, footerA: 20, footerB: 18, gap: 14 },
  portrait: { pad: 80, padTop: 170, padBottom: 150, tagSize: 28, cover: 660, block: 22, titleSteps: [[14, 100], [24, 86], [36, 72]], titleMin: 60, artistSize: 36, ctaW: 920, ctaH: 104, ctaSize: 38, qr: 300, infoSize: 28, urlSize: 24, chipSize: 20, logoH: 46, footerA: 26, footerB: 24, gap: 26 },
  landscape: { pad: 80, padTop: 64, padBottom: 150, tagSize: 24, cover: 730, block: 20, titleSteps: [[14, 96], [24, 80], [36, 66]], titleMin: 52, artistSize: 34, ctaW: 900, ctaH: 90, ctaSize: 34, qr: 230, infoSize: 25, urlSize: 21, chipSize: 21, logoH: 46, footerA: 22, footerB: 20, gap: 20 },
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

type M = ReturnType<typeof promoModel>;
type Ctx = { m: M; look: Look; s: Spec; cover: string | null; qr: QrAsset };

function Cover({ c }: { c: Ctx }) {
  const { s, look, m } = c;
  return (
    <div style={{ display: "flex", position: "relative", width: s.cover + s.block, height: s.cover + s.block }}>
      <div style={{ display: "flex", position: "absolute", left: s.block, top: s.block, width: s.cover, height: s.cover, backgroundColor: look.block }} />
      {c.cover ? (
        <img src={c.cover} width={s.cover} height={s.cover} style={{ position: "absolute", left: 0, top: 0, width: s.cover, height: s.cover, objectFit: "cover" }} />
      ) : (
        <div style={{ display: "flex", position: "absolute", left: 0, top: 0, width: s.cover, height: s.cover, alignItems: "center", justifyContent: "center", backgroundImage: look.tileBg, color: look.tileInk, fontFamily: SERIF, fontWeight: 600, fontSize: Math.round(s.cover * 0.55) }}>
          {m.letter}
        </div>
      )}
    </div>
  );
}

function Tag({ c }: { c: Ctx }) {
  const { s, look, m } = c;
  return (
    <div style={{ display: "flex", padding: `${Math.round(s.tagSize * 0.42)}px ${Math.round(s.tagSize * 1.3)}px`, borderRadius: 999, backgroundColor: look.tagBg, color: look.tagInk, fontSize: s.tagSize, fontWeight: 600, letterSpacing: Math.round(s.tagSize * 0.3), whiteSpace: "nowrap" }}>
      {m.tag}
    </div>
  );
}

function Titles({ c, align, maxWidth }: { c: Ctx; align: "center" | "flex-start"; maxWidth: number }) {
  const { s, look, m } = c;
  const size = sizeFor([...m.title].length, s.titleSteps, s.titleMin);
  const text = align === "center" ? "center" : "left";
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: align, maxWidth }}>
      <div style={{ display: "flex", justifyContent: align, textAlign: text, fontFamily: SERIF, fontWeight: 600, fontSize: size, lineHeight: 1.02, color: look.ink }}>{m.title}</div>
      <div style={{ display: "flex", justifyContent: align, textAlign: text, marginTop: Math.round(s.gap * 0.6), fontSize: s.artistSize, fontWeight: 600, letterSpacing: Math.round(s.artistSize * 0.14), lineHeight: 1.15, textTransform: "uppercase", color: look.muted }}>{m.artist}</div>
    </div>
  );
}

function Cta({ c }: { c: Ctx }) {
  const { s, look, m } = c;
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: s.ctaW, height: s.ctaH, borderRadius: Math.round(s.ctaH / 2), backgroundColor: look.accent, color: look.onAccent, fontSize: s.ctaSize, fontWeight: 600, letterSpacing: 1.5, whiteSpace: "nowrap" }}>
      {m.cta}
    </div>
  );
}

function Payments({ c, justify }: { c: Ctx; justify: "center" | "flex-start" }) {
  const { s, look, m } = c;
  if (m.payments.length === 0) return null;
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: justify, flexWrap: "wrap" }}>
      <div style={{ display: "flex", fontSize: s.chipSize, color: look.muted, marginRight: 12 }}>{m.payWith}</div>
      {m.payments.map((p) => {
        const logo = PAYMENT_LOGOS[p.id];
        return (
          <div key={p.id} style={{ display: "flex", alignItems: "center", marginRight: 10, padding: logo ? 0 : `${Math.round(s.chipSize * 0.3)}px ${Math.round(s.chipSize * 0.7)}px`, borderRadius: logo ? 10 : 999, overflow: "hidden", backgroundColor: logo ? logo.background || "#FFFFFF" : look.chipBg, border: `1.5px solid ${look.chipBorder}`, fontSize: s.chipSize, fontWeight: 600, color: look.ink, whiteSpace: "nowrap" }}>
            {logo ? <img src={logo.src} height={s.logoH} width={Math.round((s.logoH * logo.width) / logo.height)} style={{ height: s.logoH, width: Math.round((s.logoH * logo.width) / logo.height) }} /> : p.name}
            {logo && logo.withName ? <div style={{ display: "flex", padding: `0 ${Math.round(s.chipSize * 0.7)}px 0 2px`, color: "#111111" }}>{p.name}</div> : null}
          </div>
        );
      })}
    </div>
  );
}

// QR on its white plate (the quiet zone is part of the image) next to: scan label, readable link, WhatsApp contact, payments.
function BuyBlock({ c, width, align }: { c: Ctx; width: number; align: "center" | "flex-start" }) {
  const { s, look, m, qr } = c;
  const textAlign = "left" as const;
  return (
    <div style={{ display: "flex", alignItems: "center", width, justifyContent: align === "center" ? "center" : "flex-start" }}>
      <div style={{ display: "flex", flexShrink: 0, width: qr.size, height: qr.size, borderRadius: 14, backgroundColor: "#FFFFFF" }}>
        <img src={qr.dataUrl} width={qr.size} height={qr.size} style={{ width: qr.size, height: qr.size, borderRadius: 14 }} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", marginLeft: Math.round(s.gap * 1.4), flexGrow: 1, flexShrink: 1, maxWidth: width - qr.size - Math.round(s.gap * 1.4) }}>
        <div style={{ display: "flex", fontSize: s.infoSize, fontWeight: 600, color: look.ink }}>{`${m.scanLabel} ${m.orOpen}`}</div>
        <div style={{ display: "flex", flexDirection: "column", textAlign, marginTop: 4, fontSize: s.urlSize, lineHeight: 1.25, color: look.muted, wordBreak: "break-all" }}>
          <div style={{ display: "flex" }}>{m.urlLines[0]}</div>
          {m.urlLines[1] ? <div style={{ display: "flex" }}>{m.urlLines[1]}</div> : null}
        </div>
        {m.whatsapp ? (
          <div style={{ display: "flex", flexDirection: "column", marginTop: Math.round(s.gap * 0.8) }}>
            <div style={{ display: "flex", fontSize: Math.round(s.infoSize * 0.82), color: look.muted }}>{m.contactLabel}</div>
            <div style={{ display: "flex", marginTop: 2, fontSize: Math.round(s.infoSize * 1.12), fontWeight: 600, color: look.ink, whiteSpace: "nowrap" }}>{`${m.whatsappLabel}  ${m.whatsapp}`}</div>
          </div>
        ) : null}
        <div style={{ display: "flex", marginTop: Math.round(s.gap * 0.8) }}>
          <Payments c={c} justify="flex-start" />
        </div>
      </div>
    </div>
  );
}

function Footer({ c, color }: { c: Ctx; color: string }) {
  const { s, m } = c;
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", color }}>
      <div style={{ display: "flex", fontSize: s.footerA, fontWeight: 600, letterSpacing: 1 }}>{m.footerTitle}</div>
      <div style={{ display: "flex", marginTop: 2, fontSize: s.footerB, letterSpacing: 1 }}>{m.footerUrl}</div>
    </div>
  );
}

function Flyer({ input, qr, cover }: { input: PromoInput; qr: QrAsset; cover: string | null }) {
  const m = promoModel(input);
  const look = LOOKS[input.theme];
  const s = SPECS[input.format];
  const { width, height } = FORMAT_SIZES[input.format];
  const c: Ctx = { m, look, s, cover, qr };
  const inner = width - s.pad * 2;
  const root = { display: "flex", width, height, background: look.bg, color: look.ink, fontFamily: "Inter", position: "relative" } as const;
  const frame = <div style={{ display: "flex", position: "absolute", left: 22, top: 22, width: width - 44, height: height - 44, border: `2px solid ${look.frame}` }} />;
  const footerColor = look.muted;

  if (input.format === "landscape") {
    const right = width - s.pad * 2 - (s.cover + s.block) - 70;
    return (
      <div style={root}>
        {frame}
        <div style={{ display: "flex", position: "absolute", left: s.pad, top: s.padTop + 40 }}>
          <Cover c={c} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", position: "absolute", left: s.pad + s.cover + s.block + 70, top: s.padTop, width: right, height: height - s.padTop - s.padBottom, justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignSelf: "flex-start" }}>
            <Tag c={c} />
          </div>
          <Titles c={c} align="flex-start" maxWidth={right} />
          <Cta c={{ ...c, s: { ...s, ctaW: Math.min(s.ctaW, right) } }} />
          <BuyBlock c={c} width={right} align="flex-start" />
        </div>
        <div style={{ display: "flex", position: "absolute", left: 0, top: height - 108, width, justifyContent: "center" }}>
          <Footer c={c} color={footerColor} />
        </div>
      </div>
    );
  }

  return (
    <div style={root}>
      {frame}
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "space-between", position: "absolute", left: 0, top: 0, width, height, padding: `${s.padTop}px ${s.pad}px ${s.padBottom}px` }}>
        <Tag c={c} />
        <Cover c={c} />
        <Titles c={c} align="center" maxWidth={inner} />
        <Cta c={c} />
        <BuyBlock c={c} width={Math.min(inner, input.format === "square" ? 900 : 920)} align="center" />
        <Footer c={c} color={footerColor} />
      </div>
    </div>
  );
}

const QR_TARGET: Record<PromoFormat, number> = { square: 200, portrait: 300, landscape: 230 };

/** The flyer as PNG bytes, at the format's exact size. Throws if the text is undrawable or rendering fails (the caller turns that into a clean error). */
export async function renderPromoPng(input: PromoInput): Promise<Buffer> {
  promoModel(input); // validates the text before any work is done
  const qr = await qrAsset(input.url, QR_TARGET[input.format]);
  const { width, height } = FORMAT_SIZES[input.format];
  const response = new ImageResponse(<Flyer input={input} qr={qr} cover={input.coverDataUrl} />, { width, height, fonts: fonts() });
  return Buffer.from(await response.arrayBuffer());
}
