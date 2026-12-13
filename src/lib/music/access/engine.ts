import type { Locale } from "@/lib/i18n/translations";
import { normalizeDeliveryEmail } from "../delivery/email";
import {
  ACCESS_KEY_TTL_DAYS, EMAIL_KEY_TTL_DAYS, RECOVERY_KEY_TTL_DAYS, UNLOCK_TTL_MINUTES,
  generateAccessKey, hashAccessKey, looksLikeAccessKey, signAccessGrant, verifyAccessGrant, type KeyKind,
} from "./keys";
import { renderAccessEmail, accessEmailSubject } from "./template";

// Who may see an order's private data (receipt, receipt PDF, order detail) or fetch its purchased audio.
//
//   ENFORCED order  (has a music_order_access row: every order created after this ships, and any legacy order whose
//                   owner completed an email unlock) -> needs a credential. The order id alone is refused.
//   LEGACY order    (no row) -> follows MUSIC_LEGACY_ORDER_ACCESS:
//                   'open'   (default) the order id still works, exactly as before, so no existing customer link
//                            breaks until the owner chooses a sunset;
//                   'unlock' a credential is required whenever the order has an address we can verify through.
//                   An order with no address on file can never be unlocked, so it stays open in both modes.
//
// Credentials, any one of which is enough: a customer session that owns the order (My Ringo), a short-lived grant the
// server minted after verifying something else, or an active random key (hash-compared). Everything outside this
// file (database, clock, secret, email) is injected, so it is testable without any of them. Wiring: ./deps.ts.

export type LegacyMode = "open" | "unlock";

export type AccessOrder = { paid: boolean; email: string | null; artistName: string; username: string | null };

export interface AccessStore {
  isEnforced(orderId: string): Promise<boolean>; // false when the feature's tables do not exist yet (migration pending)
  enforce(orderId: string): Promise<void>;
  insertKey(orderId: string, kind: KeyKind, keyHash: string, expiresAtIso: string): Promise<void>;
  keyIsActive(orderId: string, keyHash: string, nowIso: string): Promise<boolean>; // checkout/email/recovery only
  requestUnlock(orderId: string, keyHash: string, expiresAtIso: string, minIntervalSeconds: number, maxPerDay: number): Promise<boolean>;
  redeemUnlock(orderId: string, keyHash: string, newKeyHash: string, newExpiresIso: string): Promise<boolean>;
  loadOrder(orderId: string): Promise<AccessOrder | null>;
}

export interface AccessDeps {
  store: AccessStore;
  now(): Date;
  secret(): string | null;
  legacyMode(): LegacyMode;
  siteUrl(): string;
  sendEmail(input: { to: string; subject: string; html: string; orderId: string; idempotencyKey: string }): Promise<{ ok: boolean }>;
}

export type Proof = {
  key?: string | null;
  grant?: string | null;
  // Evaluated last and only if needed (it reads the customer session).
  ownsOrder?: () => Promise<boolean>;
};

export type Decision = { ok: boolean; via: "customer" | "grant" | "key" | "legacy_open" | "none" };

const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000).toISOString();

/** Called at checkout. Returns the plaintext checkout key (shown once, never stored), or null -> the order stays legacy. */
export async function createCheckoutAccess(deps: AccessDeps, orderId: string): Promise<string | null> {
  try {
    const key = generateAccessKey();
    await deps.store.insertKey(orderId, "checkout", hashAccessKey(key), addDays(deps.now(), ACCESS_KEY_TTL_DAYS));
    await deps.store.enforce(orderId); // after the key exists: there is never an enforced order nobody can open
    return key;
  } catch (err) {
    console.error(`music order access: could not create checkout access for ${orderId}:`, (err as Error)?.message || err);
    return null;
  }
}

/** A fresh random key for a link in an email. Does not change whether the order is enforced. */
export async function mintEmailKey(deps: AccessDeps, orderId: string): Promise<string | null> {
  try {
    const key = generateAccessKey();
    await deps.store.insertKey(orderId, "email", hashAccessKey(key), addDays(deps.now(), EMAIL_KEY_TTL_DAYS));
    return key;
  } catch (err) {
    console.error(`music order access: could not mint an email key for ${orderId}:`, (err as Error)?.message || err);
    return null;
  }
}

export async function authorizeOrderAccess(deps: AccessDeps, orderId: string, proof: Proof): Promise<Decision> {
  const now = deps.now();
  const secret = deps.secret();

  if (proof.grant && secret && verifyAccessGrant(secret, orderId, proof.grant, now.getTime())) return { ok: true, via: "grant" };
  if (looksLikeAccessKey(proof.key) && (await deps.store.keyIsActive(orderId, hashAccessKey(proof.key), now.toISOString()))) return { ok: true, via: "key" };
  if (proof.ownsOrder && (await proof.ownsOrder())) return { ok: true, via: "customer" };

  if (await deps.store.isEnforced(orderId)) return { ok: false, via: "none" };

  // Legacy order.
  if (deps.legacyMode() === "unlock") {
    const order = await deps.store.loadOrder(orderId);
    if (order && normalizeDeliveryEmail(order.email)) return { ok: false, via: "none" };
  }
  return { ok: true, via: "legacy_open" };
}

/** A grant bound to this order, valid 30 minutes. Mint it only AFTER authorizeOrderAccess said yes. */
export function mintAccessGrant(deps: AccessDeps, orderId: string): string | null {
  const secret = deps.secret();
  return secret ? signAccessGrant(secret, orderId, deps.now().getTime()) : null;
}

/**
 * "Email me an access link". Always resolves with nothing: the caller answers identically whether the order exists,
 * is paid, has an address, or was rate limited, so this can never be used to probe orders or addresses. The link goes
 * ONLY to the address stored on the order, never to anything the requester supplies.
 */
export async function requestUnlock(deps: AccessDeps, orderId: string, locale: Locale): Promise<void> {
  try {
    const order = await deps.store.loadOrder(orderId);
    const email = order?.paid ? normalizeDeliveryEmail(order.email) : null;
    if (!order || !email || !order.username) return;

    const token = generateAccessKey();
    const expires = new Date(deps.now().getTime() + UNLOCK_TTL_MINUTES * 60_000);
    const allowed = await deps.store.requestUnlock(orderId, hashAccessKey(token), expires.toISOString(), 300, 5);
    if (!allowed) return;

    const url = `${deps.siteUrl().replace(/\/$/, "")}/m/${order.username}/receipt/${orderId}?u=${token}`;
    await deps.sendEmail({
      to: email,
      subject: accessEmailSubject(locale, order.artistName),
      html: renderAccessEmail({ locale, artistName: order.artistName, url }),
      orderId,
      idempotencyKey: `music-order-unlock-${hashAccessKey(token).slice(0, 32)}`,
    });
  } catch (err) {
    console.error(`music order unlock failed for ${orderId}:`, (err as Error)?.message || err);
  }
}

/** Exchanges a valid single-use unlock token for a NEW key (older keys are retired). null = refused. */
export async function redeemUnlock(deps: AccessDeps, orderId: string, token: unknown): Promise<string | null> {
  if (!looksLikeAccessKey(token)) return null;
  try {
    const newKey = generateAccessKey();
    const ok = await deps.store.redeemUnlock(orderId, hashAccessKey(token), hashAccessKey(newKey), addDays(deps.now(), RECOVERY_KEY_TTL_DAYS));
    return ok ? newKey : null;
  } catch (err) {
    console.error(`music order unlock redemption failed for ${orderId}:`, (err as Error)?.message || err);
    return null;
  }
}
