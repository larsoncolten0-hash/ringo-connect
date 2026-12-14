"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, Download, RefreshCw } from "lucide-react";
import { useLanguage } from "@/components/LanguageProvider";
import { FORMAT_SIZES, PROMO_FORMATS, PROMO_TAG_COUNT, PROMO_THEMES, type PromoFormat, type PromoTheme } from "@/lib/music/promo/model";

type Props = {
  trackId: string;
  title: string;
  artist: string;
  url: string; // as printed on the flyer
  whatsapp: string | null; // formatted, or null when the profile has none
  payments: string[]; // the payment methods the flyer shows
  coverUsable: boolean;
};

const pill = (on: boolean) =>
  `rounded-full border px-3.5 py-2 text-xs font-medium transition-colors ${on ? "border-ringo-indigo bg-ringo-indigo text-white" : "border-ringo-border bg-ringo-surface text-ringo-text hover:border-ringo-indigo/50"}`;

// The one-screen flyer studio: pick a format, see the live preview (the real PNG, from /api/music/promo/<id>), download it. No editor: the content comes from the song and the profile.
export default function PromoStudio({ trackId, title, artist, url, whatsapp, payments, coverUsable }: Props) {
  const { t, locale } = useLanguage();
  const p = t.music.promo;
  const [format, setFormat] = useState<PromoFormat>("square");
  const [theme, setTheme] = useState<PromoTheme>("paper");
  const [tag, setTag] = useState(0);
  const [lang, setLang] = useState<"en" | "fr">(locale === "fr" ? "fr" : "en");
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState("");
  const [failed, setFailed] = useState("");

  const query = `format=${format}&theme=${theme}&tag=${tag}&lang=${lang}`;
  const src = `/api/music/promo/${trackId}?${query}`;
  const full = `${src}&r=${attempt}`;
  const size = FORMAT_SIZES[format];
  // a new look = a new image URL: the preview is "ready" only for the URL that actually loaded, so a stale image is never shown as the new one
  const state: "loading" | "ready" | "error" = loaded === full ? "ready" : failed === full ? "error" : "loading";

  return (
    <div className="flex flex-col gap-5">
      <div>
        <Link href="/dashboard/music/promotion" className="inline-flex items-center gap-1.5 text-xs text-ringo-muted hover:text-ringo-text">
          <ArrowLeft size={14} aria-hidden />
          {p.backToList}
        </Link>
        <h1 className="mt-2 text-lg font-semibold text-ringo-text">{p.studioTitle}</h1>
        <p className="text-sm text-ringo-muted">
          {title} · {artist}
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="rounded-card border border-ringo-border/70 bg-ringo-surface p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <h2 className="mb-3 text-sm font-medium text-ringo-text">{p.previewHeading}</h2>
          <div className="relative mx-auto flex w-full items-center justify-center overflow-hidden rounded-lg bg-ringo-bg" style={{ maxWidth: format === "portrait" ? 360 : format === "square" ? 560 : 760 }}>
            {/* the real PNG, scaled by the browser; the download below is the full-resolution file */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              key={full}
              src={full}
              alt={`${title} - ${artist}`}
              width={size.width}
              height={size.height}
              className={`h-auto w-full ${state === "ready" ? "opacity-100" : "opacity-0"}`}
              onLoad={() => setLoaded(full)}
              onError={() => setFailed(full)}
            />
            {state === "loading" ? (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-ringo-muted" style={{ aspectRatio: `${size.width} / ${size.height}` }} role="status">
                {p.preparing}
              </div>
            ) : null}
            {state === "error" ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-xs text-ringo-muted" role="alert">
                {p.previewFailed}
                <button type="button" onClick={() => setAttempt((n) => n + 1)} className="inline-flex items-center gap-1.5 rounded-full border border-ringo-border px-3 py-1.5 text-ringo-text">
                  <RefreshCw size={12} aria-hidden />
                  {p.retry}
                </button>
              </div>
            ) : null}
          </div>
          <p className="mt-3 text-center text-xs text-ringo-muted">
            {size.width} × {size.height} px
          </p>
        </div>

        <div className="flex flex-col gap-4">
          <div className="rounded-card border border-ringo-border/70 bg-ringo-surface p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <h2 className="mb-2 text-sm font-medium text-ringo-text">{p.formatHeading}</h2>
            <div className="flex flex-wrap gap-2">
              {PROMO_FORMATS.map((f) => (
                <button key={f} type="button" aria-pressed={format === f} onClick={() => setFormat(f)} className={pill(format === f)}>
                  {p.formats[f].name}
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-ringo-muted">{p.formats[format].hint}</p>

            <h2 className="mb-2 mt-4 text-sm font-medium text-ringo-text">{p.styleHeading}</h2>
            <div className="flex flex-wrap gap-2">
              {PROMO_THEMES.map((x) => (
                <button key={x} type="button" aria-pressed={theme === x} onClick={() => setTheme(x)} className={pill(theme === x)}>
                  {p.themes[x]}
                </button>
              ))}
            </div>

            <h2 className="mb-2 mt-4 text-sm font-medium text-ringo-text">{p.headlineHeading}</h2>
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: PROMO_TAG_COUNT }, (_, i) => (
                <button key={i} type="button" aria-pressed={tag === i} onClick={() => setTag(i)} className={pill(tag === i)}>
                  {p.tags[i]}
                </button>
              ))}
            </div>

            <h2 className="mb-2 mt-4 text-sm font-medium text-ringo-text">{p.languageHeading}</h2>
            <div className="flex flex-wrap gap-2">
              {(["en", "fr"] as const).map((l) => (
                <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)} className={pill(lang === l)}>
                  {p.languages[l]}
                </button>
              ))}
            </div>

            <a
              href={`${src}&download=1`}
              download
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-full bg-ringo-indigo px-4 py-3 text-sm font-semibold text-white hover:opacity-90"
            >
              <Download size={16} aria-hidden />
              {p.download}
            </a>
            <p className="mt-1.5 text-center text-xs text-ringo-muted">{p.downloadHint}</p>
          </div>

          <div className="rounded-card border border-ringo-border/70 bg-ringo-surface p-4 text-xs shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <h2 className="mb-2 text-sm font-medium text-ringo-text">{p.usedHeading}</h2>
            <dl className="flex flex-col gap-2 text-ringo-muted">
              <div>
                <dt className="font-medium text-ringo-text">{p.usedSong}</dt>
                <dd>{title}</dd>
              </div>
              <div>
                <dt className="font-medium text-ringo-text">{p.usedArtist}</dt>
                <dd>{artist}</dd>
              </div>
              <div>
                <dt className="font-medium text-ringo-text">{p.usedLink}</dt>
                <dd className="break-all">{url}</dd>
              </div>
              <div>
                <dt className="font-medium text-ringo-text">{p.usedWhatsapp}</dt>
                <dd>{whatsapp || p.usedWhatsappMissing}</dd>
              </div>
              <div>
                <dt className="font-medium text-ringo-text">{p.usedPayments}</dt>
                <dd>{payments.join(" · ")}</dd>
              </div>
            </dl>
            {!coverUsable ? <p className="mt-2 text-ringo-muted">{p.usedCoverMissing}</p> : null}
          </div>
        </div>
      </div>
    </div>
  );
}
