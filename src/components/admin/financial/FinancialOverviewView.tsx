"use client";

import Link from "next/link";
import { useLanguage } from "@/components/LanguageProvider";
import { formatPrice } from "@/lib/currency";
import type { Money } from "@/lib/financial/money";
import { PERIOD_KEYS } from "@/lib/financial/period";
import { EARNER_SORTS, LANES, PAYOUT_PROGRAMS, type CountAmount, type EarnerRow, type EarnerSort, type FailureLine, type FinancialOverview, type LaneKey } from "@/lib/financial/overview";

// Admin Financial Overview (Phase 1). Presentation only: it receives the already-built, server-computed overview and renders it. It makes no request, offers no action and writes nothing.
// Money is always shown one currency per line; there is no code path here that adds two currencies.

type EarnersPage = { rows: EarnerRow[]; total: number; page: number; pages: number };

const card = "rounded-card border border-ringo-border/70 bg-ringo-surface p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const th = "text-left text-xs font-medium text-ringo-muted px-3 py-2 whitespace-nowrap";
const td = "px-3 py-2 align-top text-sm text-ringo-text tabular-nums";

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className={`${card} space-y-3`}>
      <div>
        <h2 className="text-base font-display font-medium text-ringo-text">{title}</h2>
        {note && <p className="text-xs text-ringo-muted mt-1">{note}</p>}
      </div>
      {children}
    </section>
  );
}

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse">
        <thead>
          <tr className="border-b border-ringo-border/60">
            {head.map((h) => (
              <th key={h} className={th}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-ringo-border/40">{children}</tbody>
      </table>
    </div>
  );
}

export default function FinancialOverviewView({
  overview,
  earners,
  earnerCurrencies,
  earnerCurrency,
  earnerSort,
  baseQuery,
}: {
  overview: FinancialOverview;
  earners: EarnersPage;
  earnerCurrencies: string[];
  earnerCurrency: string;
  earnerSort: EarnerSort;
  baseQuery: Record<string, string>;
}) {
  const { t, locale } = useLanguage();
  const f = t.adminFinancial;
  const dash = "—";

  const href = (extra: Record<string, string | number>) => {
    const q = new URLSearchParams({ ...baseQuery, ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, String(v)])) });
    return `/admin/financial?${q.toString()}`;
  };

  const Lines = ({ money }: { money: Money }) => {
    const entries = Object.entries(money).filter(([, v]) => v !== 0);
    if (entries.length === 0) return <span className="text-ringo-muted">{dash}</span>;
    return (
      <>
        {entries.map(([c, v]) => (
          <div key={c}>{formatPrice(v, c, locale)}</div>
        ))}
      </>
    );
  };
  const CA = ({ v }: { v: CountAmount }) =>
    v.count === 0 ? (
      <span className="text-ringo-muted">{dash}</span>
    ) : (
      <div>
        <div className="text-xs text-ringo-muted">{v.count}</div>
        <Lines money={v.amount} />
      </div>
    );
  const Off = () => <span className="text-amber-600 dark:text-amber-400 text-xs">{f.unavailable}</span>;

  const laneName: Record<LaneKey, string> = { music: f.laneMusic, shop: f.laneShop, church: f.laneChurch };
  const programName = { music: f.programMusic, shop: f.programShop, church: f.programChurch, affiliate: f.programAffiliate, ambassador: f.programAmbassador };
  const periodName: Record<string, string> = {
    today: f.periodToday,
    yesterday: f.periodYesterday,
    thisWeek: f.periodThisWeek,
    thisMonth: f.periodThisMonth,
    lastMonth: f.periodLastMonth,
    thisYear: f.periodThisYear,
    allTime: f.periodAllTime,
    custom: f.periodCustom,
  };
  const sourceName: Record<FailureLine["source"], string> = { shop: f.sourceShop, church: f.sourceChurch, protection: f.sourceProtection, subscriptions: f.sourceSubscriptions };
  const sortName: Record<EarnerSort, string> = { net: f.sortNet, gross: f.sortGross, outstanding: f.sortOutstanding, count: f.sortCount };

  const sourceDown = overview.sources.some((s) => !s.ok);
  const p = overview.period;
  const rec = overview.music.reconciliation;
  const verifiedAllTime = overview.payouts.total.paidAllTime.provider_verified;

  return (
    <div className="space-y-5 max-w-6xl">
      <header className="space-y-1">
        <h1 className="text-xl font-display font-medium text-ringo-text">{f.title}</h1>
        <p className="text-sm text-ringo-muted">{f.subtitle}</p>
      </header>

      <section className={`${card} space-y-3`}>
        <p className="text-xs font-medium text-ringo-muted">{f.periodLabel}</p>
        <div className="flex flex-wrap gap-2">
          {PERIOD_KEYS.filter((k) => k !== "custom").map((k) => (
            <Link key={k} href={`/admin/financial?period=${k}`} className={`px-3 py-1.5 rounded-full text-xs border ${p.key === k ? "bg-ringo-indigo text-white border-ringo-indigo" : "border-ringo-border/70 text-ringo-text"}`}>
              {periodName[k]}
            </Link>
          ))}
        </div>
        <form method="get" action="/admin/financial" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="period" value="custom" />
          <label className="text-xs text-ringo-muted">
            {f.from}
            <input type="date" name="from" defaultValue={p.fromKey ?? ""} required className="block mt-1 rounded-lg border border-ringo-border/70 bg-ringo-surface px-2 py-1.5 text-sm text-ringo-text" />
          </label>
          <label className="text-xs text-ringo-muted">
            {f.to}
            <input type="date" name="to" defaultValue={p.toKey ?? ""} required className="block mt-1 rounded-lg border border-ringo-border/70 bg-ringo-surface px-2 py-1.5 text-sm text-ringo-text" />
          </label>
          <button type="submit" className={`px-3 py-1.5 rounded-lg text-xs border ${p.key === "custom" ? "bg-ringo-indigo text-white border-ringo-indigo" : "border-ringo-border/70 text-ringo-text"}`}>
            {f.apply}
          </button>
        </form>
        <p className="text-xs text-ringo-muted">
          {p.fromKey && p.toKey ? `${p.fromKey} → ${p.toKey} · ` : ""}
          {f.zoneNote} {f.perCurrencyNote}
        </p>
        {p.fellBack && <p className="text-xs text-amber-600 dark:text-amber-400">{f.periodFellBack}</p>}
      </section>

      {!overview.demoExclusion.established && <div className="rounded-card border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300">{f.demoUnavailableBanner}</div>}

      {overview.demoExclusion.established && (
      <>
      {overview.anyTruncated && <div className="rounded-card border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300">{f.truncatedBanner}</div>}
      {sourceDown && <div className="rounded-card border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300">{f.sourceDownBanner}</div>}

      {rec.available && rec.difference !== 0 && (
        <div className="rounded-card border border-red-500/40 bg-red-500/10 p-4 space-y-2">
          <h2 className="text-base font-display font-medium text-red-600 dark:text-red-400">{f.reconTitle}</h2>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm text-ringo-text tabular-nums">
            <div className="flex justify-between gap-3"><dt>{f.reconPaid}</dt><dd>{rec.paidOrders}</dd></div>
            <div className="flex justify-between gap-3"><dt>{f.reconEarnings}</dt><dd>{rec.earningsRecords}</dd></div>
            <div className="flex justify-between gap-3 font-medium"><dt>{f.reconDifference}</dt><dd>{rec.difference}</dd></div>
            <div className="flex justify-between gap-3"><dt>{f.reconWithId}</dt><dd>{rec.paidWithoutEarningsWithFapshiId}</dd></div>
            <div className="flex justify-between gap-3"><dt>{f.reconWithoutId}</dt><dd>{rec.paidWithoutEarningsWithoutFapshiId}</dd></div>
            <div className="flex justify-between gap-3"><dt>{f.reconOrphans}</dt><dd>{rec.earningsWithoutPaidOrder}</dd></div>
            <div className="flex justify-between gap-3"><dt>{f.reconOther}</dt><dd>{rec.otherMethodPaid}</dd></div>
          </dl>
          <p className="text-xs text-ringo-muted">
            {f.reconExplain} {f.reconAllTime}
          </p>
        </div>
      )}

      <Section title={f.marketplaceTitle} note={f.marketplaceNote}>
        <Table head={[f.colLane, f.colCurrency, f.colCollected, f.colRevenue, f.colEarnings, f.colSales]}>
          {LANES.flatMap((lane) => {
            const flow = overview.marketplace[lane];
            if (!flow.available)
              return [
                <tr key={lane}>
                  <td className={td}>{laneName[lane]}</td>
                  <td className={td} colSpan={5}><Off /></td>
                </tr>,
              ];
            const currencies = Object.keys(flow.totals);
            if (currencies.length === 0)
              return [
                <tr key={lane}>
                  <td className={td}>{laneName[lane]}</td>
                  <td className={`${td} text-ringo-muted`} colSpan={5}>{dash}</td>
                </tr>,
              ];
            return currencies.map((c) => (
              <tr key={`${lane}-${c}`}>
                <td className={td}>{laneName[lane]}</td>
                <td className={td}>{c}</td>
                <td className={td}>{formatPrice(flow.totals[c].gross, c, locale)}</td>
                <td className={td}>{formatPrice(flow.totals[c].fee, c, locale)}</td>
                <td className={td}>{formatPrice(flow.totals[c].net, c, locale)}</td>
                <td className={td}>{flow.totals[c].count}</td>
              </tr>
            ));
          })}
        </Table>
        {(!rec.available || rec.difference !== 0) && <p className="text-xs text-amber-700 dark:text-amber-300">{f.musicLedgerOnlyNote}</p>}
        {LANES.some((l) => overview.marketplace[l].reversedCount > 0) && (
          <p className="text-xs text-ringo-muted">
            {f.reversedLine}: {LANES.filter((l) => overview.marketplace[l].reversedCount > 0).map((l) => `${laneName[l]} ${overview.marketplace[l].reversedCount}`).join(" · ")}
          </p>
        )}
      </Section>

      <Section title={f.unverifiedTitle} note={f.unverifiedNote}>
        {overview.music.collectionUnverified.available ? (
          <Table head={[f.colLane, f.orders, f.colCollected]}>
            <tr>
              <td className={td}>{f.unverifiedWithId}</td>
              <td className={td}>{overview.music.collectionUnverified.withFapshiId.count}</td>
              <td className={td}><Lines money={overview.music.collectionUnverified.withFapshiId.amount} /></td>
            </tr>
            <tr>
              <td className={td}>{f.unverifiedWithoutId}</td>
              <td className={td}>{overview.music.collectionUnverified.withoutFapshiId.count}</td>
              <td className={td}><Lines money={overview.music.collectionUnverified.withoutFapshiId.amount} /></td>
            </tr>
          </Table>
        ) : (
          <Off />
        )}
        <p className="text-xs text-ringo-muted">
          {f.attemptsLabel} {overview.music.unconfirmedAttempts.available ? <strong className="text-ringo-text">{overview.music.unconfirmedAttempts.count}</strong> : <Off />}
        </p>
        {rec.available && rec.difference === 0 && <p className="text-xs text-ringo-muted">{f.reconOk}</p>}
      </Section>

      <Section title={f.liabilitiesTitle} note={f.liabilitiesNote}>
        <Table head={[f.colLane, f.colReady, f.colHeld, f.colRequested, f.colOwed]}>
          {LANES.map((lane) => {
            const l = overview.liabilities[lane];
            return (
              <tr key={lane}>
                <td className={td}>{laneName[lane]}</td>
                {l.available ? (
                  <>
                    <td className={td}><Lines money={l.readyToRequest} /></td>
                    <td className={td}><Lines money={l.heldUntilAvailable} /></td>
                    <td className={td}><Lines money={l.inPayoutRequest} /></td>
                    <td className={`${td} font-medium`}><Lines money={l.owedTotal} /></td>
                  </>
                ) : (
                  <td className={td} colSpan={4}><Off /></td>
                )}
              </tr>
            );
          })}
        </Table>
      </Section>

      <Section title={f.payoutsTitle} note={f.payoutsNote}>
        <div className="rounded-lg border border-ringo-border/60 p-3">
          <p className="text-xs text-ringo-muted">{f.verifiedPaidOut}</p>
          <div className="text-lg font-display font-medium text-ringo-text tabular-nums">
            {verifiedAllTime.count === 0 ? formatPrice(0, "XAF", locale) : <Lines money={verifiedAllTime.amount} />}
          </div>
          <p className="text-xs text-ringo-muted mt-1">{f.verifiedExplain}</p>
          <p className="text-xs text-ringo-muted mt-1">{f.payoutEvidenceNote}</p>
        </div>
        <Table head={[f.colProgram, f.pendingRequests, f.processing, f.reconRequired]}>
          {[...PAYOUT_PROGRAMS, "total" as const].map((k) => {
            const row = k === "total" ? overview.payouts.total : overview.payouts.programs[k];
            return (
              <tr key={k}>
                <td className={`${td} ${k === "total" ? "font-medium" : ""}`}>{k === "total" ? f.programTotal : programName[k]}</td>
                {row.available ? (
                  <>
                    <td className={td}><CA v={row.requested} /></td>
                    <td className={td}><CA v={row.processing} /></td>
                    <td className={td}><CA v={row.reconciliationRequired} /></td>
                  </>
                ) : (
                  <td className={td} colSpan={3}><Off /></td>
                )}
              </tr>
            );
          })}
        </Table>
        {(["paidInPeriod", "paidAllTime"] as const).map((scope) => (
          <div key={scope} className="space-y-1">
            <p className="text-xs font-medium text-ringo-muted">{scope === "paidInPeriod" ? f.paidInPeriod : f.paidAllTime}</p>
            <Table head={[f.colProgram, f.paidVerified, f.paidAttested, f.paidUnverified]}>
              {[...PAYOUT_PROGRAMS, "total" as const].map((k) => {
                const row = k === "total" ? overview.payouts.total : overview.payouts.programs[k];
                return (
                  <tr key={k}>
                    <td className={`${td} ${k === "total" ? "font-medium" : ""}`}>{k === "total" ? f.programTotal : programName[k]}</td>
                    {row.available ? (
                      <>
                        <td className={td}><CA v={row[scope].provider_verified} /></td>
                        <td className={td}><CA v={row[scope].manually_attested} /></td>
                        <td className={td}><CA v={row[scope].unverified} /></td>
                      </>
                    ) : (
                      <td className={td} colSpan={3}><Off /></td>
                    )}
                  </tr>
                );
              })}
            </Table>
          </div>
        ))}
        <div className="flex flex-wrap gap-3 text-xs">
          <Link href="/admin/music-payouts" className="text-ringo-indigo underline">{f.linkMusicPayouts}</Link>
          <Link href="/admin/shop-payouts" className="text-ringo-indigo underline">{f.linkShopPayouts}</Link>
        </div>
      </Section>

      <Section title={f.subsTitle} note={f.subsNote}>
        {overview.subscriptions.available ? (
          <Table head={[f.colLane, f.orders, f.colCollected]}>
            <tr><td className={td}>{f.subsSubscription}</td><td className={td}>{overview.subscriptions.subscription.count}</td><td className={td}><Lines money={overview.subscriptions.subscription.amount} /></td></tr>
            <tr><td className={td}>{f.subsBundle}</td><td className={td}>{overview.subscriptions.cardBundle.count}</td><td className={td}><Lines money={overview.subscriptions.cardBundle.amount} /></td></tr>
            <tr><td className={td}>{f.subsManual}</td><td className={td}>{overview.subscriptions.manual.count}</td><td className={td}><Lines money={overview.subscriptions.manual.amount} /></td></tr>
          </Table>
        ) : (
          <Off />
        )}
        {overview.subscriptions.available && (
          <ul className="text-xs text-ringo-muted space-y-0.5">
            <li>{f.subsManualFree}: {overview.subscriptions.manualFreePlanCount}</li>
            <li>{f.subsMatched}: {overview.subscriptions.matchedToSignupCount}</li>
            <li>{f.subsUnclassified}: {overview.subscriptions.unclassifiedCount}</li>
            <li>{f.subsUntied}: {overview.subscriptions.untiedToUserCount}</li>
          </ul>
        )}
      </Section>

      <Section title={f.signupTitle} note={f.signupNote}>
        {overview.signupPurchases.available ? (
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm text-ringo-text tabular-nums">
            <div className="flex justify-between gap-3"><dt>{f.signupCount}</dt><dd>{overview.signupPurchases.count}</dd></div>
            <div className="flex justify-between gap-3"><dt>{f.signupAmount}</dt><dd><Lines money={overview.signupPurchases.derivedAmount} /></dd></div>
            <div className="flex justify-between gap-3"><dt>{f.signupUnpriced}</dt><dd>{overview.signupPurchases.unpricedCount}</dd></div>
            <div className="flex justify-between gap-3"><dt>{f.signupAwaiting}</dt><dd>{overview.signupPurchases.awaitingCount}</dd></div>
          </dl>
        ) : (
          <Off />
        )}
        <p className="text-xs text-amber-700 dark:text-amber-300">
          {f.signupUnattributedNote} {f.signupUnattributedCounts}: <strong>{overview.signupPurchases.unattributedCount} / {overview.signupPurchases.unattributedAwaitingCount}</strong>
        </p>
      </Section>

      <Section title={f.protectionTitle} note={f.protectionNote}>
        {overview.protection.available ? (
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm text-ringo-text tabular-nums">
            <div className="flex justify-between gap-3"><dt>{f.protectionCharge}</dt><dd><Lines money={overview.protection.charge} /></dd></div>
            <div className="flex justify-between gap-3"><dt>{f.protectionRelease}</dt><dd><Lines money={overview.protection.release} /></dd></div>
            <div className="flex justify-between gap-3"><dt>{f.protectionRefund}</dt><dd><Lines money={overview.protection.refund} /></dd></div>
            <div className="flex justify-between gap-3"><dt>{f.protectionFee}</dt><dd><Lines money={overview.protection.feeRecognized} /></dd></div>
          </dl>
        ) : (
          <Off />
        )}
      </Section>

      <Section title={f.failuresTitle} note={f.failuresNote}>
        <Table head={[f.colSource, f.colFailed, f.colExpired, f.colCancelled, f.colReview, f.colPastExpiry, f.colInProgress]}>
          {overview.failures.map((line) => (
            <tr key={line.source}>
              <td className={td}>{sourceName[line.source]}</td>
              {line.available ? (
                <>
                  <td className={td}>{line.failed}</td>
                  <td className={td}>{line.expired}</td>
                  <td className={td}>{line.cancelled}</td>
                  <td className={td}>{line.paymentReview}</td>
                  <td className={td}>{line.pastExpiry}</td>
                  <td className={td}>{line.inProgress}</td>
                </>
              ) : (
                <td className={td} colSpan={6}><Off /></td>
              )}
            </tr>
          ))}
        </Table>
        <p className="text-xs text-ringo-muted">{f.musicNoFailures}</p>
      </Section>

      <Section title={f.earnersTitle} note={f.earnersNote}>
        {earnerCurrencies.length === 0 ? (
          <p className="text-sm text-ringo-muted">{f.earnersEmpty}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {earnerCurrencies.map((c) => (
                <Link key={c} href={href({ cur: c, sort: earnerSort, page: 1 })} className={`px-2.5 py-1 rounded-full border ${c === earnerCurrency ? "bg-ringo-indigo text-white border-ringo-indigo" : "border-ringo-border/70 text-ringo-text"}`}>
                  {c}
                </Link>
              ))}
              <span className="text-ringo-muted ml-2">{f.sortBy}</span>
              {EARNER_SORTS.map((s) => (
                <Link key={s} href={href({ cur: earnerCurrency, sort: s, page: 1 })} className={`px-2.5 py-1 rounded-full border ${s === earnerSort ? "bg-ringo-indigo text-white border-ringo-indigo" : "border-ringo-border/70 text-ringo-text"}`}>
                  {sortName[s]}
                </Link>
              ))}
            </div>
            {earners.rows.length === 0 ? (
              <p className="text-sm text-ringo-muted">{f.earnersEmpty}</p>
            ) : (
              <Table head={[f.colUser, f.colCategory, f.colSales, f.colCollected, f.colCommission, f.colEarnings, f.colOutstanding]}>
                {earners.rows.map((r) => (
                  <tr key={`${r.userId}-${r.currency}`}>
                    <td className={td}>
                      <div>{r.name || r.username || dash}</div>
                      {r.username && r.name && <div className="text-xs text-ringo-muted">@{r.username}</div>}
                    </td>
                    <td className={td}>{r.category || dash}</td>
                    <td className={td}>{r.count}</td>
                    <td className={td}>{formatPrice(r.gross, r.currency, locale)}</td>
                    <td className={td}>{formatPrice(r.fee, r.currency, locale)}</td>
                    <td className={`${td} font-medium`}>{formatPrice(r.net, r.currency, locale)}</td>
                    <td className={td}>{formatPrice(r.outstanding, r.currency, locale)}</td>
                  </tr>
                ))}
              </Table>
            )}
            {earners.pages > 1 && (
              <div className="flex items-center gap-3 text-xs text-ringo-muted">
                {earners.page > 1 && <Link href={href({ cur: earnerCurrency, sort: earnerSort, page: earners.page - 1 })} className="text-ringo-indigo underline">{f.prev}</Link>}
                <span>{f.page} {earners.page} {f.of} {earners.pages}</span>
                {earners.page < earners.pages && <Link href={href({ cur: earnerCurrency, sort: earnerSort, page: earners.page + 1 })} className="text-ringo-indigo underline">{f.next}</Link>}
              </div>
            )}
          </>
        )}
      </Section>

      <Section title={f.methodTitle}>
        <ul className="list-disc pl-5 text-xs text-ringo-muted space-y-1">
          <li>{f.method1}</li>
          <li>{f.method2}</li>
          <li>{f.method3}</li>
          <li>{f.method4}</li>
          <li>{f.method5}</li>
          <li>{f.method6}</li>
        </ul>
        <p className="text-xs text-ringo-muted">{f.generatedAt}: {overview.generatedAt}</p>
      </Section>
      </>
      )}
    </div>
  );
}
