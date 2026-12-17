import { redirect } from "next/navigation";
import { assertAdmin } from "@/lib/assertAdmin";
import { createAdminClient } from "@/lib/supabase/server";
import { resolvePeriod } from "@/lib/financial/period";
import { EARNER_SORTS, buildFinancialOverview, rankEarners, type EarnerSort } from "@/lib/financial/overview";
import FinancialOverviewView from "@/components/admin/financial/FinancialOverviewView";

// Admin Financial Overview (Phase 1): READ-ONLY. Every figure is read through src/lib/financial, which only ever selects from the existing ledgers. Like every admin page this is
// always rendered fresh (see src/app/admin/settings/page.tsx), and it re-checks admin access itself: the layout redirect and the hidden nav link are not the security boundary.
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function AdminFinancialPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const admin = await assertAdmin();
  if (!admin) redirect("/dashboard");

  const period = resolvePeriod({ period: first(searchParams.period), from: first(searchParams.from), to: first(searchParams.to) });
  const overview = await buildFinancialOverview(createAdminClient(), period);

  const currencies = Array.from(new Set(overview.earners.map((e) => e.currency))).sort((a, b) => (a === "XAF" ? -1 : b === "XAF" ? 1 : a.localeCompare(b)));
  const wanted = first(searchParams.cur);
  const earnerCurrency = wanted && currencies.includes(wanted) ? wanted : currencies[0] ?? "XAF";
  const sortParam = first(searchParams.sort);
  const earnerSort: EarnerSort = (EARNER_SORTS as readonly string[]).includes(sortParam ?? "") ? (sortParam as EarnerSort) : "net";
  const earners = rankEarners(overview.earners, { currency: earnerCurrency, sort: earnerSort, page: Number(first(searchParams.page)) || 1 });

  // The period parameters every link on the page carries, so paging and sorting never silently change the period.
  const baseQuery: Record<string, string> = { period: period.key };
  if (period.key === "custom" && period.fromKey && period.toKey) {
    baseQuery.from = period.fromKey;
    baseQuery.to = period.toKey;
  }

  return <FinancialOverviewView overview={overview} earners={earners} earnerCurrencies={currencies} earnerCurrency={earnerCurrency} earnerSort={earnerSort} baseQuery={baseQuery} />;
}
