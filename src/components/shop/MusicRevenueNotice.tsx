"use client";

import Link from "next/link";
import { Info } from "lucide-react";
import { useLanguage } from "@/components/LanguageProvider";

// Shown on the Business Toolkit screens (reports, bookkeeping, record sale, invoices) for Music & Entertainment artists, so the totals are never mistaken for
// the artist's whole revenue: shop merchandise, manual sales and invoices are counted here; songs, releases and tickets stay in the Music systems.
export default function MusicRevenueNotice() {
  const { t } = useLanguage();
  const c = t.musicRevenueNotice;
  return (
    <aside role="note" className="mb-4 flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-950">
      <Info size={18} className="mt-0.5 shrink-0" aria-hidden />
      <div className="min-w-0 text-sm">
        <p className="font-semibold">{c.title}</p>
        <p className="mt-0.5 text-[13px] leading-snug">{c.body}</p>
        <Link href="/dashboard/music" className="mt-1.5 inline-block text-[13px] font-semibold underline underline-offset-2">{c.link}</Link>
      </div>
    </aside>
  );
}
