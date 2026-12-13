import crypto from "crypto";

// Credentials that stand between an order id and a customer's private order data.
//
// The order UUID is an IDENTIFIER, not a secret: it appears in receipt emails, confirmation URLs, browser history and
// referrers. These credentials are what actually authorise access to an order's receipt, receipt PDF, order detail
// and purchased audio.
//
//   key    256-bit random, shown to its holder once, stored only as a SHA-256 hash (music_order_access_keys.key_hash).
//   grant  a short-lived (30 min) HMAC the server mints AFTER it has verified a key / unlock / customer session, so a
//          page can authorise its own follow-up calls (PDF, audio) without putting the long-lived key in every request
//          and without relying on cookies (in-app browsers often drop them). Stateless; bound to one order.

export const ACCESS_KEY_TTL_DAYS = 180; // checkout key (the buyer's own browser)
export const EMAIL_KEY_TTL_DAYS = 90; // link in a receipt email
export const RECOVERY_KEY_TTL_DAYS = 90; // issued after a successful email unlock
export const UNLOCK_TTL_MINUTES = 15;
export const GRANT_TTL_SECONDS = 30 * 60;

export const ACCESS_KEY_HEADER = "x-order-key";
export const ACCESS_GRANT_HEADER = "x-order-grant";

export type KeyKind = "checkout" | "email" | "recovery" | "unlock";

export const generateAccessKey = (): string => crypto.randomBytes(32).toString("base64url");
export const hashAccessKey = (key: string): string => crypto.createHash("sha256").update(key).digest("hex");
export const looksLikeAccessKey = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);

const sign = (secret: string, orderId: string, exp: number): string =>
  crypto.createHmac("sha256", secret).update(`music-access-grant:v1:${orderId}:${exp}`).digest("base64url");

/** "<expiry-epoch-seconds>.<hmac>" — bound to exactly one order. */
export function signAccessGrant(secret: string, orderId: string, nowMs: number, ttlSeconds: number = GRANT_TTL_SECONDS): string {
  const exp = Math.floor(nowMs / 1000) + ttlSeconds;
  return `${exp}.${sign(secret, orderId, exp)}`;
}

export function verifyAccessGrant(secret: string, orderId: string, grant: unknown, nowMs: number): boolean {
  if (typeof grant !== "string" || grant.length > 100) return false;
  const m = /^(\d{9,12})\.([A-Za-z0-9_-]{43})$/.exec(grant);
  if (!m) return false;
  const exp = Number(m[1]);
  if (!Number.isFinite(exp) || exp * 1000 <= nowMs) return false;
  const expected = Buffer.from(sign(secret, orderId, exp));
  const given = Buffer.from(m[2]);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}
