"use client";

import { useState } from "react";
import { Check, Copy, ExternalLink, Share2 } from "lucide-react";
import { useLanguage } from "@/components/LanguageProvider";
import { DEFAULT_SHOP_NAME, SHOP_NAME_MAX, sanitizeShopName } from "@/lib/shopName";

// The artist's Shop settings at the top of the Shop section: the shop's own name and its public link. Music & Entertainment only (rendered by the shop layout).
// The name is validated again on the server (/api/shop/name); the link is simply /{username}/shop, the same Shop URL every other category has.
export default function ShopSettingsCard({ username, initialName }: { username: string; initialName: string | null }) {
  const { t } = useLanguage();
  const c = t.artistShop;
  const [name, setName] = useState(initialName ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const path = `/${username}/shop`;
  const url = typeof window === "undefined" ? path : `${window.location.origin}${path}`;

  const save = async () => {
    setError("");
    const local = sanitizeShopName(name);
    if (!local.ok) {
      setError(local.error === "too_long" ? c.errTooLong(SHOP_NAME_MAX) : c.errInvalid);
      setState("error");
      return;
    }
    setState("saving");
    try {
      const res = await fetch("/api/shop/name", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shop_name: local.value }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.code === "too_long" ? c.errTooLong(SHOP_NAME_MAX) : data.code === "invalid" ? c.errInvalid : data.code === "unavailable" ? c.errUnavailable : c.errGeneric);
        setState("error");
        return;
      }
      setName(data.shop_name ?? "");
      setState("saved");
      window.setTimeout(() => setState("idle"), 2500);
    } catch {
      setError(c.errGeneric);
      setState("error");
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard blocked: the link is still visible and selectable below
    }
  };
  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ title: name || DEFAULT_SHOP_NAME, url });
      else await copy();
    } catch {
      // the share sheet was dismissed
    }
  };

  return (
    <section className="mb-5 rounded-3xl border border-ringo-stone-200 bg-white p-4 sm:p-5">
      <h2 className="font-display text-base font-semibold">{c.settingsTitle}</h2>
      <p className="mt-1 text-xs text-ringo-stone-500">{c.songsNote}</p>

      <label className="mt-4 flex flex-col gap-1.5">
        <span className="text-xs font-medium">{c.nameLabel}</span>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (state !== "idle") setState("idle");
            }}
            maxLength={SHOP_NAME_MAX + 10}
            placeholder={c.namePlaceholder}
            className="min-h-[44px] w-full rounded-2xl border border-ringo-stone-300 bg-transparent px-4 text-[15px] outline-none focus:ring-2 focus:ring-ringo-indigo/40"
          />
          <button
            type="button"
            onClick={() => void save()}
            disabled={state === "saving"}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-full bg-ringo-indigo px-5 text-sm font-semibold text-white disabled:opacity-60"
          >
            {state === "saved" && <Check size={15} />}
            {state === "saving" ? c.saving : state === "saved" ? c.saved : c.save}
          </button>
        </div>
        <span className="text-[11px] text-ringo-stone-500">{c.nameHint(DEFAULT_SHOP_NAME)}</span>
        {state === "error" && error && <span role="alert" className="text-xs text-red-600">{error}</span>}
      </label>

      <div className="mt-4">
        <p className="text-xs font-medium">{c.linkLabel}</p>
        <p className="mt-1 break-all rounded-2xl bg-ringo-stone-50 px-3 py-2 text-sm" data-testid="shop-link">{url}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" onClick={() => void copy()} className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-ringo-stone-300 px-4 text-sm font-medium">
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? c.copied : c.copy}
          </button>
          <button type="button" onClick={() => void share()} className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-ringo-stone-300 px-4 text-sm font-medium">
            <Share2 size={14} />
            {c.share}
          </button>
          <a href={path} target="_blank" rel="noreferrer" className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-ringo-stone-300 px-4 text-sm font-medium">
            <ExternalLink size={14} />
            {c.viewShop}
          </a>
        </div>
      </div>
    </section>
  );
}
