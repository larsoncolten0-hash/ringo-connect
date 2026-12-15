"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { MailCheck, RefreshCw } from "lucide-react";
import { useLanguage } from "@/components/LanguageProvider";
import type { DeliveryMonitor, MonitorRow } from "@/lib/music/delivery/monitor";

// Admin-only view of the music delivery pipeline (see src/lib/music/delivery/monitor.ts). Buyers' addresses appear
// here and nowhere an artist or fan can reach: the /admin layout gates the page and assertAdmin gates the API.

const STATUS_STYLES: Record<string, string> = {
  abandoned: "bg-red-500/10 text-red-500",
  failed: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
  stuck_sending: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
};

function StatTile({ label, value, warn }: { label: string; value: number | string; warn?: boolean }) {
  return (
    <div className="rounded-card border border-ringo-border/70 bg-ringo-surface p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <p className="text-xs text-ringo-muted mb-1.5">{label}</p>
      <p className={`text-xl font-display font-medium tabular-nums tracking-[-0.02em] ${warn ? "text-red-500" : "text-ringo-text"}`}>{value}</p>
    </div>
  );
}

export default function AdminMusicDeliveriesView({ monitor }: { monitor: DeliveryMonitor }) {
  const { t, locale } = useLanguage();
  const m = t.adminMusicDeliveries;
  const router = useRouter();
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString(locale === "fr" ? "fr-FR" : "en-GB") : "—");
  const statusLabel = (s: string) => (m.status as Record<string, string>)[s] ?? s;
  const kindLabel = (k: string | null) => (k ? (m.kind as Record<string, string>)[k] ?? k : null);

  async function retry(row: MonitorRow, confirmResend = false) {
    setBusy(row.orderId);
    try {
      const res = await fetch(`/api/admin/music/deliveries/${row.orderId}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: emails[row.orderId] || undefined, confirm_resend: confirmResend }),
      });
      const data = await res.json().catch(() => ({}));
      const key = data?.result as string | undefined;
      setNotes((n) => ({ ...n, [row.orderId]: (key && (m.result as Record<string, string>)[key]) || m.result.error }));
      if (res.ok) router.refresh();
    } catch {
      setNotes((n) => ({ ...n, [row.orderId]: m.result.error }));
    } finally {
      setBusy(null);
    }
  }

  const { totals, provider, attention } = monitor;

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-display font-medium text-ringo-text flex items-center gap-2">
            <MailCheck size={18} className="text-ringo-indigo" /> {m.title}
          </h1>
          <p className="text-sm text-ringo-muted mt-1 max-w-2xl">{m.subtitle}</p>
        </div>
        <button onClick={() => router.refresh()} className="inline-flex items-center gap-1.5 text-xs font-medium text-ringo-indigo hover:underline shrink-0">
          <RefreshCw size={12} /> {m.refresh}
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <StatTile label={m.totals.tracked} value={totals.tracked} />
        <StatTile label={m.totals.awaiting} value={totals.awaiting} />
        <StatTile label={m.totals.processing} value={totals.processing} />
        <StatTile label={m.totals.sent} value={totals.sent} />
        <StatTile label={m.totals.failed} value={totals.failed} warn={totals.failed > 0} />
        <StatTile label={m.totals.needsAttention} value={totals.needsAttention} warn={totals.needsAttention > 0} />
        <StatTile label={m.totals.stuck} value={totals.stuckProcessing} warn={totals.stuckProcessing > 0} />
        <StatTile label={m.totals.paidWithoutRow} value={`${totals.paidWithoutRow}${totals.paidWithoutRowCapped ? "+" : ""}`} warn={totals.paidWithoutRow > 0} />
      </div>

      <section className="rounded-card border border-ringo-border/70 bg-ringo-surface p-4">
        <h2 className="text-sm font-medium text-ringo-text mb-1">{m.providerHeading}</h2>
        <p className="text-xs text-ringo-muted mb-3 max-w-2xl">{m.providerNote}</p>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <StatTile label={m.provider.accepted} value={provider.accepted} />
          <StatTile label={m.provider.delivered} value={provider.delivered} />
          <StatTile label={m.provider.bounced} value={provider.bounced} warn={provider.bounced > 0} />
          <StatTile label={m.provider.complained} value={provider.complained} warn={provider.complained > 0} />
          <StatTile label={m.provider.failed} value={provider.failed} warn={provider.failed > 0} />
        </div>
      </section>

      <section>
        <h2 className="text-sm font-medium text-ringo-text mb-3">{m.attentionHeading}</h2>
        {attention.length === 0 ? (
          <p className="text-sm text-ringo-muted rounded-card border border-ringo-border/70 bg-ringo-surface p-4">{m.empty}</p>
        ) : (
          <ul className="space-y-3">
            {attention.map((row) => (
              <li key={`${row.orderId}-${row.status}`} className="rounded-card border border-ringo-border/70 bg-ringo-surface p-4 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${STATUS_STYLES[row.status] ?? "bg-ringo-indigo/10 text-ringo-indigo"}`}>{statusLabel(row.status)}</span>
                  {kindLabel(row.kind) && <span className="text-[11px] text-ringo-muted">{kindLabel(row.kind)}</span>}
                  {row.providerStatus && (
                    <span className="text-[11px] text-ringo-muted">
                      {m.providerSays}: {row.providerStatus}
                    </span>
                  )}
                  <span className="ml-auto font-mono text-[11px] text-ringo-muted">{row.orderId}</span>
                </div>
                <p className="text-xs text-ringo-text break-words">{row.lastError || "—"}</p>
                <p className="text-[11px] text-ringo-muted">
                  {m.attempts}: {row.attempts} · {m.lastAttempt}: {fmt(row.lastAttemptAt)} · {m.nextAttempt}: {fmt(row.nextAttemptAt)} · {row.recipientEmail}
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    type="email"
                    inputMode="email"
                    value={emails[row.orderId] ?? ""}
                    onChange={(e) => setEmails((s) => ({ ...s, [row.orderId]: e.target.value }))}
                    placeholder={m.correctAddress}
                    className="min-w-0 flex-1 basis-56 rounded-lg border border-ringo-border bg-ringo-surface px-3 py-1.5 text-xs text-ringo-text"
                  />
                  <button
                    onClick={() => retry(row)}
                    disabled={busy === row.orderId}
                    className="rounded-lg bg-ringo-indigo px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                  >
                    {busy === row.orderId ? m.working : emails[row.orderId] ? m.retryWithAddress : m.retry}
                  </button>
                </div>
                {notes[row.orderId] && <p className="text-xs text-ringo-muted">{notes[row.orderId]}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
