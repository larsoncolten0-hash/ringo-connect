// Admin Financial Overview (Phase 1): the reporting period. Pure (no database, no network). Every boundary is an Africa/Douala calendar day
// (the same zone as every other Business Toolkit figure), turned into instants with the existing bookkeeping helpers.
import { DEFAULT_TIME_ZONE, isDateKey, localRangeInstants, monthRange, toLocalDateKey } from "@/lib/bookkeeping/summary";

export const PERIOD_KEYS = ["today", "yesterday", "thisWeek", "thisMonth", "lastMonth", "thisYear", "allTime", "custom"] as const;
export type PeriodKey = (typeof PERIOD_KEYS)[number];
export const DEFAULT_PERIOD: PeriodKey = "thisMonth";

export type FinancialPeriod = {
  key: PeriodKey;
  /** Inclusive Douala calendar days; null for "all time". */
  fromKey: string | null;
  toKey: string | null;
  /** Inclusive start instant and EXCLUSIVE end instant (ISO); null for "all time". */
  start: string | null;
  endExclusive: string | null;
  timeZone: string;
  /** True when the request asked for something unusable (bad custom dates) and the default period was used instead. */
  fellBack: boolean;
};

function shiftDay(dateKey: string, days: number): string {
  const d = new Date(`${dateKey}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function build(key: PeriodKey, fromKey: string | null, toKey: string | null, fellBack = false): FinancialPeriod {
  if (fromKey === null || toKey === null) return { key, fromKey: null, toKey: null, start: null, endExclusive: null, timeZone: DEFAULT_TIME_ZONE, fellBack };
  const { start, endExclusive } = localRangeInstants(fromKey, toKey);
  return { key, fromKey, toKey, start, endExclusive, timeZone: DEFAULT_TIME_ZONE, fellBack };
}

export function resolvePeriod(input: { period?: string | null; from?: string | null; to?: string | null }, now: Date = new Date()): FinancialPeriod {
  const today = toLocalDateKey(now);
  const key = (PERIOD_KEYS as readonly string[]).includes(input.period ?? "") ? (input.period as PeriodKey) : DEFAULT_PERIOD;

  switch (key) {
    case "today":
      return build(key, today, today);
    case "yesterday": {
      const y = shiftDay(today, -1);
      return build(key, y, y);
    }
    case "thisWeek": {
      // Weeks start on Monday.
      const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 = Sunday
      return build(key, shiftDay(today, -((dow + 6) % 7)), today);
    }
    case "thisMonth":
      return build(key, monthRange(today).from, today);
    case "lastMonth": {
      const lastOfPrev = shiftDay(monthRange(today).from, -1);
      return build(key, monthRange(lastOfPrev).from, lastOfPrev);
    }
    case "thisYear":
      return build(key, `${today.slice(0, 4)}-01-01`, today);
    case "allTime":
      return build(key, null, null);
    case "custom": {
      const from = input.from ?? "";
      const to = input.to ?? "";
      if (isDateKey(from) && isDateKey(to) && from <= to) return build(key, from, to);
      return { ...build(DEFAULT_PERIOD, monthRange(today).from, today), fellBack: true };
    }
  }
}

/** True when the instant falls inside the period. An "all time" period contains every dated row; a row with no usable date is never inside a bounded period. */
export function inPeriod(timestamp: string | null | undefined, period: FinancialPeriod): boolean {
  if (period.start === null || period.endExclusive === null) return true;
  if (!timestamp) return false;
  const t = new Date(timestamp).getTime();
  if (!Number.isFinite(t)) return false;
  return t >= new Date(period.start).getTime() && t < new Date(period.endExclusive).getTime();
}
