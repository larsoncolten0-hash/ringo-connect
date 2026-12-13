"use client";

import { ArrowLeft, Loader2, Lock, Minus, Music, Plus } from "lucide-react";
import { useLanguage } from "@/components/LanguageProvider";
import { hexToRgba } from "@/lib/color";
import { formatPrice } from "@/lib/currency";
import { onAccent, readableAccent } from "@/lib/productCheckout/contrast";
import { MAX_QUANTITY } from "@/lib/productCheckout/constants";

// The song checkout. A presentational view that mirrors the Business & E-commerce checkout
// (src/components/checkout/ProductCheckout.tsx): same header, product summary box, quantity stepper, details
// form, payment-method pills, Mobile Money number and sticky pay bar, with the same classes and the same
// `productCheckout` copy. It deliberately does NOT use that file's CheckoutController: that controller talks to
// the product-order API, while a song is ordered, paid, verified and delivered by the existing music routes,
// which MusicStorePage keeps driving. All state and every request stay in MusicStorePage; this renders and reports.
// No Ringo Protection anywhere: music purchases never use it.

export interface MusicSongCheckoutProps {
  song: { name: string; artist: string; image: string | null; unitPrice: number };
  currency: string;
  quantity: number;
  onQuantity: (next: number) => void;
  name: string;
  phone: string;
  email: string;
  payPhone: string;
  supporterName: string;
  medium: "mobile money" | "orange money";
  onChange: (patch: Partial<{ name: string; phone: string; email: string; payPhone: string; supporterName: string }>) => void;
  onMedium: (m: "mobile money" | "orange money") => void;
  submitting: boolean;
  error: string;
  onSubmit: () => void;
  onBack: () => void;
  accent: string;
}

// Same palette the rest of the music storefront uses (white page, dark text), with the artist's accent.
const BG = "#FFFFFF";
const FG = "#14202B";

function FieldShell({ label, hint, optional, children }: { label: string; hint?: string; optional?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium" style={{ opacity: 0.75 }}>
        {label}
        {optional && <span style={{ opacity: 0.6 }}> · {optional}</span>}
      </span>
      {children}
      {hint && <span className="text-[11px]" style={{ opacity: 0.55 }}>{hint}</span>}
    </label>
  );
}

export default function MusicSongCheckout(p: MusicSongCheckoutProps) {
  const { t, locale } = useLanguage();
  const c = t.productCheckout;
  const m = t.music;
  const { accent } = p;
  const hairline = hexToRgba(FG, 0.14);
  const btnText = onAccent(accent);
  const accentFg = readableAccent(accent, BG, FG);
  const money = (amount: number) => formatPrice(amount, p.currency, locale);
  const total = p.song.unitPrice * p.quantity;

  const inputStyle = { borderColor: hairline, color: FG, ["--tw-ring-color" as string]: hexToRgba(accent, 0.5) } as React.CSSProperties;
  const inputCls = "w-full rounded-2xl border bg-transparent px-4 py-3 text-[15px] outline-none transition focus:ring-2 min-h-[48px]";
  const primaryBtn = "flex h-12 w-full items-center justify-center gap-2 rounded-full text-[15px] font-semibold shadow-lg transition active:scale-[0.98] disabled:opacity-60";

  return (
    <div className="min-h-screen" style={{ backgroundColor: BG, color: FG }}>
      <div className="mx-auto max-w-lg px-4 pt-4" style={{ paddingBottom: 132 }}>
        <div className="flex items-center gap-3 pb-5">
          <button
            type="button"
            onClick={p.onBack}
            aria-label={c.back}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition active:scale-90"
            style={{ border: `1px solid ${hairline}` }}
          >
            <ArrowLeft size={18} />
          </button>
          <div className="min-w-0">
            <h1 className="font-display text-xl font-semibold tracking-[-0.02em]">{c.pageTitle}</h1>
            <p className="truncate text-xs" style={{ opacity: 0.6 }}>{c.soldBy} Ringo Connect Ltd</p>
          </div>
        </div>

        <div className="flex flex-col gap-6">
          {p.error && (
            <p role="alert" className="rounded-2xl px-4 py-3 text-sm" style={{ backgroundColor: hexToRgba("#EF4444", 0.14) }}>{p.error}</p>
          )}

          {/* What am I buying, how much, from whom */}
          <section className="flex gap-4 rounded-3xl p-3" style={{ border: `1px solid ${hairline}`, backgroundColor: hexToRgba(FG, 0.03) }}>
            <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-2xl" style={{ backgroundColor: hexToRgba(FG, 0.06) }}>
              {p.song.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.song.image} alt={p.song.name} className="h-full w-full object-cover" />
              ) : (
                <div className="flex h-full w-full items-center justify-center" style={{ backgroundColor: hexToRgba(accent, 0.14) }}>
                  <Music size={24} style={{ color: accentFg }} />
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="line-clamp-2 text-[15px] font-semibold leading-snug">{p.song.name}</p>
              {p.song.artist && <p className="mt-0.5 line-clamp-1 text-xs" style={{ opacity: 0.6 }}>{p.song.artist}</p>}
              <p className="mt-1 text-sm font-semibold" style={{ color: accentFg }} suppressHydrationWarning>{money(p.song.unitPrice)}</p>
            </div>
          </section>

          {/* Quantity */}
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">{c.quantity}</span>
            <div className="flex items-center gap-1 rounded-full p-1" style={{ border: `1px solid ${hairline}` }}>
              <button type="button" aria-label={c.decreaseQuantity} disabled={p.submitting || p.quantity <= 1} onClick={() => p.onQuantity(p.quantity - 1)} className="flex h-11 w-11 items-center justify-center rounded-full transition active:scale-90 disabled:opacity-40"><Minus size={16} /></button>
              <span className="w-8 text-center text-sm font-semibold tabular-nums outline-none" aria-live="polite">{p.quantity}</span>
              <button type="button" aria-label={c.increaseQuantity} disabled={p.submitting || p.quantity >= MAX_QUANTITY} onClick={() => p.onQuantity(p.quantity + 1)} className="flex h-11 w-11 items-center justify-center rounded-full transition active:scale-90 disabled:opacity-40"><Plus size={16} /></button>
            </div>
          </div>

          {/* Customer details */}
          <section className="flex flex-col gap-4">
            <h2 className="text-[11px] font-medium uppercase tracking-[0.16em]" style={{ opacity: 0.55 }}>{c.detailsHeading}</h2>
            <FieldShell label={c.nameLabel}>
              <input value={p.name} onChange={(e) => p.onChange({ name: e.target.value })} placeholder={c.namePlaceholder} autoComplete="name" disabled={p.submitting} className={inputCls} style={inputStyle} />
            </FieldShell>
            <FieldShell label={c.phoneLabel} hint={c.phoneHint}>
              <input value={p.phone} onChange={(e) => p.onChange({ phone: e.target.value })} placeholder={c.phonePlaceholder} inputMode="tel" autoComplete="tel" disabled={p.submitting} className={inputCls} style={inputStyle} />
            </FieldShell>
            {/* Required: the song is emailed here (the server enforces the same rule). */}
            <FieldShell label={m.emailLabelRequired}>
              <input value={p.email} onChange={(e) => p.onChange({ email: e.target.value })} placeholder={m.emailPlaceholder} inputMode="email" type="email" autoComplete="email" required disabled={p.submitting} className={inputCls} style={inputStyle} />
            </FieldShell>
            {/* Optional: the name printed on the appreciation certificate that comes with the song. Left empty = an anonymous certificate. Never required, never the buyer's contact details. */}
            <FieldShell label={m.certificate.nameLabel} hint={m.certificate.nameHint} optional={c.emailOptional}>
              <input value={p.supporterName} onChange={(e) => p.onChange({ supporterName: e.target.value })} placeholder={m.certificate.namePlaceholder} maxLength={40} autoComplete="off" disabled={p.submitting} className={inputCls} style={inputStyle} />
            </FieldShell>
          </section>

          {/* Payment */}
          <section className="flex flex-col gap-4">
            <h2 className="text-[11px] font-medium uppercase tracking-[0.16em]" style={{ opacity: 0.55 }}>{c.paymentHeading}</h2>
            <div>
              <p className="mb-2 text-xs font-medium" style={{ opacity: 0.75 }}>{c.paymentMethodLabel}</p>
              <div className="flex gap-2" role="radiogroup" aria-label={c.paymentMethodLabel}>
                {([["mobile money", c.mtn], ["orange money", c.orange]] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={p.medium === id}
                    disabled={p.submitting}
                    onClick={() => p.onMedium(id)}
                    className="min-h-[48px] flex-1 rounded-full text-sm font-semibold transition active:scale-[0.98]"
                    style={p.medium === id ? { backgroundColor: accent, color: btnText, border: "1.5px solid transparent" } : { border: `1.5px solid ${hairline}` }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <FieldShell label={c.payNumberLabel} hint={c.payNumberHint}>
              <input value={p.payPhone} onChange={(e) => p.onChange({ payPhone: e.target.value })} placeholder="6XX XX XX XX" inputMode="tel" autoComplete="tel" disabled={p.submitting} className={inputCls} style={inputStyle} />
            </FieldShell>
            <p className="flex items-center gap-1.5 text-[11px]" style={{ opacity: 0.55 }}><Lock size={12} />{c.securePayNote}</p>
          </section>
        </div>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-30 backdrop-blur-xl" style={{ backgroundColor: hexToRgba(BG, 0.86), borderTop: `1px solid ${hairline}`, paddingBottom: "max(env(safe-area-inset-bottom), 12px)" }}>
        <div className="mx-auto flex max-w-lg flex-col gap-2 px-4 pt-3">
          <div className="flex items-baseline justify-between text-sm">
            <span style={{ opacity: 0.7 }}>{c.total}</span>
            <span className="text-lg font-semibold tabular-nums" suppressHydrationWarning>{money(total)}</span>
          </div>
          <button type="button" onClick={p.onSubmit} disabled={p.submitting} aria-busy={p.submitting} className={primaryBtn} style={{ backgroundColor: accent, color: btnText }}>
            {p.submitting ? (
              <>
                <Loader2 size={17} className="animate-spin" />
                {c.submitting}
              </>
            ) : (
              c.payButton(money(total))
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
