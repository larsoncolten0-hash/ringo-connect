// Weekly Tuesday payout release (Music, Shop, Protection, Church). The TypeScript twin of public.next_payout_tuesday() in
// supabase/migrations/2027-01-23_tuesday_payout_release.sql: earnings made from Tuesday 00:00 to Monday 23:59 (Africa/Douala) become withdrawable the FOLLOWING Tuesday at 00:00.
// Tuesday does not pay anyone: the seller still requests the withdrawal. Availability itself is still `available_at <= now()` in the database; this module only computes the
// date a row will get (for the "next release" line) and how a matured total is shown against the admin-configured minimum.

export const PAYOUT_TIME_ZONE = "Africa/Douala";

// Africa/Douala is UTC+1 all year with no daylight saving, so a fixed offset is exact. If that ever changed, the SQL (which uses the zone name) and this twin would have to change
// together; scripts/tests/tuesdayPayoutRelease.test.mjs pins both.
const DOUALA_OFFSET_MS = 60 * 60 * 1000;

/** The next Tuesday 00:00 Africa/Douala STRICTLY after `from` (an instant exactly at Tuesday 00:00 belongs to the new week, so it gets +7 days). */
export function nextPayoutTuesday(from: Date | number | string = Date.now()): Date {
  const at = new Date(from).getTime();
  if (!Number.isFinite(at)) throw new Error("nextPayoutTuesday: invalid date");
  const local = new Date(at + DOUALA_OFFSET_MS); // the Douala wall clock, read with the UTC getters
  const isoDow = local.getUTCDay() === 0 ? 7 : local.getUTCDay(); // Mon=1 ... Tue=2 ... Sun=7
  const daysAhead = ((2 - isoDow + 6) % 7) + 1; // 7 on a Tuesday, 1 on a Monday, 2 on a Sunday, 6 on a Wednesday
  const localMidnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + daysAhead);
  return new Date(localMidnight - DOUALA_OFFSET_MS);
}

const toCents = (n: number) => Math.round(n * 100);

/**
 * How a lane's MATURED, unclaimed total (status unclaimed, payout_id null, available_at <= now: exactly the set the request-payout functions sum) is shown against the
 * admin-configured minimum for that lane and currency.
 *   - at or above the minimum  -> Available (the seller can request it)
 *   - below the minimum        -> Pending / Accumulating: it carries forward and is added to the next Tuesday's earnings
 *   - no minimum (null, undefined, 0 or less) -> Available. This is also what the database does for a currency that has no configured minimum (Music USD): unchanged.
 * It never decides what can be withdrawn: request_*_payout() still enforces the minimum itself. It only keeps the dashboard truthful.
 */
export function releasableBalance(matured: number, minimum: number | null | undefined): { available: number; accumulating: number } {
  if (!Number.isFinite(matured) || toCents(matured) <= 0) return { available: 0, accumulating: 0 };
  if (minimum == null || !Number.isFinite(minimum) || toCents(minimum) <= 0) return { available: matured, accumulating: 0 };
  return toCents(matured) >= toCents(minimum) ? { available: matured, accumulating: 0 } : { available: 0, accumulating: matured };
}

/** The release date as the seller reads it, always in Douala time (the day the release really happens), in the seller's language. */
export function formatReleaseDate(iso: string | Date, locale: string): string {
  return new Intl.DateTimeFormat(locale === "fr" ? "fr-FR" : "en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: PAYOUT_TIME_ZONE }).format(new Date(iso));
}
