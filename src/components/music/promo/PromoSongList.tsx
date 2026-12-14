"use client";

import Link from "next/link";
import { Megaphone } from "lucide-react";
import { useLanguage } from "@/components/LanguageProvider";

export type PromoListSong = { id: string; title: string; artist: string; cover: string | null; reason: string | null };

// The songs of the Music Promotion tab. A song that cannot be promoted (see src/lib/music/promo/eligibility.ts) is listed with the plain reason instead of an action.
export default function PromoSongList({ songs }: { songs: PromoListSong[] }) {
  const { t } = useLanguage();
  const p = t.music.promo;
  const ready = songs.filter((s) => !s.reason);
  const blocked = songs.filter((s) => s.reason);

  const row = (s: PromoListSong) => (
    <div key={s.id} className="flex flex-wrap items-center gap-3 rounded-card border border-ringo-border/70 bg-ringo-surface p-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      {s.cover ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={s.cover} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover" />
      ) : (
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-ringo-indigo/10 text-lg font-semibold text-ringo-indigo" aria-hidden>
          {([...s.title][0] || "♪").toUpperCase()}
        </div>
      )}
      <div className="min-w-[10rem] flex-1">
        <p className="truncate text-sm font-medium text-ringo-text">{s.title}</p>
        <p className="truncate text-xs text-ringo-muted">{s.artist}</p>
        {s.reason ? <p className="mt-1 text-xs text-ringo-muted">{(p.reasons as Record<string, string>)[s.reason]}</p> : null}
      </div>
      {!s.reason ? (
        <Link href={`/dashboard/music/promotion/${s.id}`} className="inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-ringo-indigo px-4 py-2.5 text-xs font-semibold text-white hover:opacity-90 sm:w-auto">
          <Megaphone size={14} aria-hidden />
          {p.createFlyer}
        </Link>
      ) : null}
    </div>
  );

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-lg font-semibold text-ringo-text">{p.pageTitle}</h1>
        <p className="mt-1 max-w-xl text-sm text-ringo-muted">{p.pageIntro}</p>
      </div>
      {songs.length === 0 ? <p className="rounded-card border border-ringo-border/70 bg-ringo-surface p-5 text-sm text-ringo-muted">{p.noSongs}</p> : null}
      {ready.length > 0 ? <div className="flex flex-col gap-2.5">{ready.map(row)}</div> : null}
      {blocked.length > 0 ? (
        <div className="flex flex-col gap-2.5">
          <h2 className="text-xs font-medium uppercase tracking-wide text-ringo-muted">{p.unavailableHeading}</h2>
          {blocked.map(row)}
        </div>
      ) : null}
    </div>
  );
}
