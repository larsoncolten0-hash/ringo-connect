import crypto from "crypto";

// The credential in a delivery email's download link.
//
// It is NOT the order id. The order id is also the access key to the public receipt page and the receipt PDF,
// is shown in URLs the fan may share or screenshot, and is therefore treated as a lower-grade secret. This token
// is separate, 256 bits, scoped to ONE purchase's own tracks, expiring, and retired when the fan requests a
// resend. Only its SHA-256 is stored (music_delivery_emails.token_hash).
//
// It is derived (HMAC) rather than random so that retrying a send after a crash rebuilds the byte-identical
// email, which is what lets the provider's idempotency key swallow a duplicate instead of mailing it twice.

export const DELIVERY_TOKEN_TTL_DAYS = 30;

type Env = Record<string, string | undefined>;

/** MUSIC_DELIVERY_TOKEN_SECRET if set, otherwise the service-role key (server-only, never sent to a browser). Null = delivery must not run. */
export function deliveryTokenSecret(env: Env = process.env): string | null {
  const secret = env.MUSIC_DELIVERY_TOKEN_SECRET || env.SUPABASE_SERVICE_ROLE_KEY || "";
  return secret.length >= 16 ? secret : null;
}

export function deriveDeliveryToken(secret: string, rowId: string, version: number): string {
  return crypto.createHmac("sha256", secret).update(`music-delivery:v1:${rowId}:${version}`).digest("base64url");
}

export function hashDeliveryToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/** Cheap shape check so a malformed value never reaches the database. */
export const looksLikeDeliveryToken = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

export const looksLikeUuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
