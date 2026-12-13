// Address handling for music delivery. Pure — no I/O — so the checkout route, the browser form and the delivery
// engine all apply the exact same rule.

// local@domain.tld — no whitespace, no second "@", none of the characters that break a header or a list of addresses.
const PART = "[^\\s@<>\"',;:()\\[\\]\\\\]";
const SIMPLE_EMAIL = new RegExp(`^${PART}+@${PART}+\\.${PART}{2,}$`);

/** A trimmed, lower-cased address, or null when it is not a plausible single email address. */
export function normalizeDeliveryEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value.length === 0 || value.length > 254) return null;
  if (!SIMPLE_EMAIL.test(value)) return null;
  const [local, domain] = value.split("@");
  if (local.length > 64 || domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) return null;
  return value.toLowerCase();
}

export const isValidDeliveryEmail = (raw: unknown): boolean => normalizeDeliveryEmail(raw) !== null;
