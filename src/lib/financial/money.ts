// Admin Financial Overview (Phase 1): money arithmetic that can never mix currencies.
// Every total is a map { currency -> amount }. There is deliberately no function that adds two currencies together,
// and nothing here converts one currency into another.
export type Money = Record<string, number>;

export const UNKNOWN_CURRENCY = "UNKNOWN";

export function normalizeCurrency(currency: unknown): string {
  const c = typeof currency === "string" ? currency.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(c) ? c : UNKNOWN_CURRENCY;
}

/** Whole minor units (hundredths), so repeated additions never drift. */
const toMinor = (v: number) => Math.round(v * 100);

export function toAmount(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : 0;
}

/** Adds `value` to the bucket for `currency`. Mutates and returns `money`. A non-numeric value adds nothing. */
export function addMoney(money: Money, currency: unknown, value: unknown): Money {
  const c = normalizeCurrency(currency);
  money[c] = (toMinor(money[c] ?? 0) + toMinor(toAmount(value))) / 100;
  return money;
}

export function mergeMoney(into: Money, other: Money): Money {
  for (const [c, v] of Object.entries(other)) addMoney(into, c, v);
  return into;
}

export function isZeroMoney(money: Money): boolean {
  return Object.values(money).every((v) => toMinor(v) === 0);
}

export function currenciesOf(...maps: Money[]): string[] {
  return Array.from(new Set(maps.flatMap((m) => Object.keys(m)))).sort((a, b) => (a === "XAF" ? -1 : b === "XAF" ? 1 : a.localeCompare(b)));
}
