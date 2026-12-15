import type { Locale } from "@/lib/i18n/translations";
import { isValidDeliveryEmail, normalizeDeliveryEmail } from "./email";
import { attachmentModeFor, planAttachments, type AttachmentMode } from "./plan";
import { deriveDeliveryToken, hashDeliveryToken, DELIVERY_TOKEN_TTL_DAYS } from "./token";
import { backoffMinutes, classifyFailure, isPermanent, withKind, MISSING_AUDIO_WAIT_MINUTES, PROVIDER_CONFIG_WAIT_MINUTES, RATE_LIMIT_WAIT_MINUTES } from "./classify";
import { deliverySubject, mp3FileName, renderMusicDeliveryEmail } from "./template";

// Automatic MP3 delivery by email — the whole state machine, with every side effect (database, storage, email
// provider, clock, Fapshi) injected through `DeliveryDeps` so it is testable without any of them. The production
// wiring is in ./deps.ts.
//
// The guarantees, and what enforces each:
//   * Nothing is sent before the payment is verified server-side. A row is created 'awaiting_payment' and only the
//     payment-confirmation path (src/lib/musicOrderPayment.ts, after Fapshi confirmed THIS order's own transaction
//     for THIS amount) or an explicit Fapshi re-verification may move it to 'pending'. claim() never returns an
//     'awaiting_payment' row, and processDelivery re-checks the order is paid before it reads a single file.
//   * Exactly one send per attempt. claim() is one atomic UPDATE; only its winner proceeds. A worker that died
//     mid-send leaves a 'sending' row whose lease expires; its replacement rebuilds the byte-identical email
//     (deterministic token, same attachments) under the SAME provider idempotency key, so even a send that did
//     go through but was never recorded is not mailed twice (within the provider's 24h key lifetime).
//   * Retry without duplication: failures go back to 'failed' with a backoff and a bounded attempt count; they
//     never create orders, charges or earnings (this module cannot — it has no access to any of them).
//   * A fan resend is a new, deliberate send: it verifies the original purchase, is rate limited by the database,
//     bumps token_version (new link, new idempotency key) and always mails the address stored at checkout.

export const DELIVERY_LEASE_SECONDS = 300;
export const DELIVERY_MAX_ATTEMPTS = 8;
export const RESEND_COOLDOWN_SECONDS = 300;

export type DeliveryStatus = "awaiting_payment" | "pending" | "sending" | "sent" | "failed" | "abandoned" | "skipped";

export type DeliveryRow = {
  id: string;
  order_id: string;
  recipient_email: string;
  locale: Locale;
  status: DeliveryStatus;
  attempts: number; // monotonic claim fence
  attempts_floor: number; // attempts value when the current delivery cycle started
  next_attempt_at: string;
  token_version: number;
  token_expires_at: string | null;
  sent_at: string | null;
};

// How long to leave an 'awaiting_payment' row alone after Fapshi did not confirm it, so a poll that runs every
// few seconds cannot turn into a Fapshi lookup every few seconds.
const VERIFY_RECHECK_MINUTES = 15;

export type DeliveryTrack = {
  id: string;
  title: string;
  artistName: string;
  path: string;
  downloadEnabled: boolean;
};

export type DeliveryOrder = {
  id: string;
  paymentStatus: string | null;
  customerEmail: string | null;
  artistName: string;
  replyTo: string | null;
  // Purchased tracks that have a protected (full) file, in purchase order, de-duplicated. The preview clip is a
  // different column and is never part of this list.
  tracks: DeliveryTrack[];
  // True when the order contains any song/release line at all (even one with no deliverable file).
  hasMusicItems: boolean;
  // Purchased tracks whose downloads are ON but that have no protected file recorded (the artist never uploaded
  // it, or it was removed). Distinct from "the artist turned downloads off", which is a deliberate skip.
  unavailableTracks?: number;
};

export interface DeliveryStore {
  getRow(orderId: string): Promise<DeliveryRow | null>;
  insertAwaiting(orderId: string, email: string, locale: Locale): Promise<void>; // no-op if a row exists
  activate(orderId: string): Promise<void>; // awaiting_payment -> pending only
  deferVerification(orderId: string, until: string): Promise<void>; // awaiting_payment rows only
  claim(orderId: string, leaseSeconds: number): Promise<DeliveryRow | null>;
  restart(orderId: string, cooldownSeconds: number): Promise<DeliveryRow | null>;
  setToken(rowId: string, tokenHash: string, expiresAt: string): Promise<void>;
  // `note` is recorded in last_error on a SUCCESSFUL send, for a warning worth a person's attention (some files were missing).
  complete(row: DeliveryRow, result: { mode: AttachmentMode; messageId: string | null; note?: string | null }): Promise<boolean>;
  release(row: DeliveryRow, result: { status: "failed" | "abandoned" | "skipped" | "pending"; error: string; retryAt: string | null; refundAttempt: boolean }): Promise<void>;
  loadOrder(orderId: string): Promise<DeliveryOrder | null>;
  findByTokenHash(hash: string): Promise<DeliveryRow | null>;
  listDue(limit: number): Promise<string[]>; // order ids
  // Reconciliation (optional so a store without them still works): paid song/release orders with NO delivery row,
  // and an administrator's restart, which, unlike a fan resend, has no cooldown and may correct the address.
  listPaidWithoutRow?(limit: number): Promise<string[]>;
  adminRestart?(orderId: string, newEmail: string | null): Promise<DeliveryRow | null>;
}

export interface DeliveryDeps {
  store: DeliveryStore;
  now(): Date;
  // [0,1). Present in production so retries are spread out; absent in tests, which then see the exact schedule.
  random?(): number;
  tokenSecret(): string | null;
  siteUrl(): string;
  fileSize(path: string): Promise<number | null>;
  // True when the object exists in the protected bucket. Only asked when fileSize could not say; absent = assume it does.
  fileExists?(path: string): Promise<boolean>;
  readFile(path: string): Promise<Buffer | null>;
  send(input: {
    to: string;
    subject: string;
    html: string;
    replyTo: string | null;
    attachments: { filename: string; content: Buffer }[];
    idempotencyKey: string;
    orderId: string;
  }): Promise<{ ok: boolean; providerMessageId?: string; error?: string; status?: number }>;
  // Re-asks Fapshi whether THIS order's own transaction succeeded for THIS amount. Only used when no verified
  // activation was recorded (a crash between "paid" and activation, or a resend for an older order).
  verifyFapshiPaid(orderId: string): Promise<boolean>;
}

export type ProcessOutcome = "sent" | "not_claimed" | "not_ready" | "skipped" | "failed" | "abandoned" | "misconfigured" | "no_row";

const iso = (d: Date) => d.toISOString();
const plusMinutes = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

// --------------------------------------------------------------------------------------------------------------
// Creating the row at checkout (never deliverable yet)
// --------------------------------------------------------------------------------------------------------------
export async function registerDeliveryAtCheckout(deps: DeliveryDeps, orderId: string, rawEmail: unknown, locale: unknown): Promise<void> {
  const email = normalizeDeliveryEmail(rawEmail);
  if (!email) return;
  await deps.store.insertAwaiting(orderId, email, locale === "fr" ? "fr" : "en");
}

// --------------------------------------------------------------------------------------------------------------
// Payment verified -> make deliverable. ONLY call this after the server has confirmed the Fapshi payment.
// --------------------------------------------------------------------------------------------------------------
export async function activateVerifiedDelivery(deps: DeliveryDeps, orderId: string): Promise<"activated" | "not_applicable"> {
  let row = await deps.store.getRow(orderId);
  if (!row) {
    // Order created before this feature, or the checkout-time insert failed: create the row now.
    const order = await deps.store.loadOrder(orderId);
    const email = normalizeDeliveryEmail(order?.customerEmail);
    if (!order || !order.hasMusicItems || !email) return "not_applicable";
    await deps.store.insertAwaiting(orderId, email, "en");
    row = await deps.store.getRow(orderId);
    if (!row) return "not_applicable";
  }
  await deps.store.activate(orderId);
  return "activated";
}

// --------------------------------------------------------------------------------------------------------------
// Claim -> build -> send -> record
// --------------------------------------------------------------------------------------------------------------
export async function processDelivery(deps: DeliveryDeps, orderId: string): Promise<ProcessOutcome> {
  const secret = deps.tokenSecret();
  if (!secret) {
    console.error("music delivery: no token secret configured (MUSIC_DELIVERY_TOKEN_SECRET / SUPABASE_SERVICE_ROLE_KEY); not sending");
    return "misconfigured";
  }

  const row = await deps.store.claim(orderId, DELIVERY_LEASE_SECONDS);
  if (!row) return "not_claimed";

  const now = deps.now();
  const fail = async (error: string, opts: { refund?: boolean; status?: "failed" | "abandoned" | "skipped" | "pending"; retryInMinutes?: number } = {}) => {
    // Attempts are counted per delivery cycle: a fan resend starts a new cycle with a fresh budget.
    const cycleAttempts = row.attempts - row.attempts_floor;
    const attemptsUsed = opts.refund ? Math.max(0, cycleAttempts - 1) : cycleAttempts;
    const abandon = !opts.refund && opts.status === undefined && attemptsUsed >= DELIVERY_MAX_ATTEMPTS;
    const status = abandon ? "abandoned" : opts.status ?? "failed";
    const wait = opts.retryInMinutes ?? backoffMinutes(attemptsUsed, deps.random);
    await deps.store.release(row, {
      status,
      error: error.slice(0, 500),
      retryAt: status === "failed" || status === "pending" ? iso(plusMinutes(now, wait)) : null,
      refundAttempt: !!opts.refund,
    });
    return status === "abandoned" ? ("abandoned" as const) : status === "skipped" ? ("skipped" as const) : opts.refund ? ("not_ready" as const) : ("failed" as const);
  };

  try {
    const order = await deps.store.loadOrder(orderId);
    // Defence in depth on top of the row state: never touch a file for an order that is not paid.
    if (!order || order.paymentStatus !== "paid") return await fail("order_not_paid", { refund: true, status: "pending", retryInMinutes: 15 });

    let tracks = order.tracks.filter((t) => t.downloadEnabled && t.path);
    let unavailable = order.unavailableTracks ?? 0;
    if (tracks.length === 0) {
      // The fan paid for a file that is not there yet: NOT a skip. Keep the paid order visible and try again later,
      // so it delivers once the artist uploads it, and ends up needing attention if it never does.
      if (unavailable > 0) return await fail(withKind("missing_audio", `${unavailable} purchased file(s) have no protected audio`), { retryInMinutes: MISSING_AUDIO_WAIT_MINUTES });
      // The artist turned downloads off on these tracks (tracks.download_enabled): honour it, do not email the file.
      return await fail("nothing_deliverable", { status: "skipped" });
    }

    const token = deriveDeliveryToken(secret, row.id, row.token_version);
    const expiresAt = iso(new Date(now.getTime() + DELIVERY_TOKEN_TTL_DAYS * 86_400_000));
    await deps.store.setToken(row.id, hashDeliveryToken(token), expiresAt);

    const sizes = await Promise.all(tracks.map(async (t) => ({ id: t.id, size: await deps.fileSize(t.path).catch(() => null) })));

    // A track whose size is unknown might simply have no listing metadata, or its file might be gone. Ask the storage
    // directly; a failed check counts as "present" so a storage hiccup is never mistaken for a missing file.
    if (deps.fileExists) {
      const gone = new Set<string>();
      await Promise.all(
        sizes.map(async (s) => {
          if (s.size !== null) return;
          const track = tracks.find((t) => t.id === s.id)!;
          if (!(await deps.fileExists!(track.path).catch(() => true))) gone.add(s.id);
        })
      );
      if (gone.size > 0) {
        unavailable += gone.size;
        tracks = tracks.filter((t) => !gone.has(t.id));
        for (let i = sizes.length - 1; i >= 0; i--) if (gone.has(sizes[i].id)) sizes.splice(i, 1);
        if (tracks.length === 0) return await fail(withKind("missing_audio", `${gone.size} purchased file(s) are missing from storage`), { retryInMinutes: MISSING_AUDIO_WAIT_MINUTES });
      }
    }
    const plan = planAttachments(sizes);

    const attachments: { filename: string; content: Buffer }[] = [];
    const attachedIds = new Set<string>();
    for (const id of plan.attach) {
      const track = tracks.find((t) => t.id === id)!;
      const buf = await deps.readFile(track.path).catch(() => null);
      // A file that cannot be read (or turns out to be larger than its listed size) degrades to a link, never to a failed delivery.
      if (!buf || buf.length === 0 || buf.length > 20 * 1024 * 1024) continue;
      attachments.push({ filename: mp3FileName(track.artistName || order.artistName, track.title), content: buf });
      attachedIds.add(id);
    }
    // Re-check the real total: sizes came from listing metadata, bytes are what actually gets sent.
    let total = attachments.reduce((n, a) => n + a.content.length, 0);
    while (total > 20 * 1024 * 1024 && attachments.length > 0) {
      const dropped = attachments.pop()!;
      total -= dropped.content.length;
      const lastId = [...attachedIds].pop()!;
      attachedIds.delete(lastId);
    }

    const mode = attachmentModeFor(attachedIds.size, tracks.length);
    const base = deps.siteUrl().replace(/\/$/, "");
    const html = renderMusicDeliveryEmail({
      locale: row.locale,
      artistName: order.artistName,
      mode,
      tracks: tracks.map((t) => ({ id: t.id, title: t.title, url: `${base}/api/music/delivery/${token}/${t.id}` })),
    });

    const result = await deps.send({
      to: row.recipient_email,
      subject: deliverySubject(row.locale, tracks[0].title, tracks.length - 1),
      html,
      replyTo: order.replyTo,
      attachments,
      idempotencyKey: `music-delivery-${row.id}-v${row.token_version}`.slice(0, 256),
      orderId,
    });

    if (result.ok) {
      // What the provider accepted is not proof the fan received it; the provider's delivery events (see providerEvents.ts) say that.
      await deps.store.complete(row, { mode, messageId: result.providerMessageId ?? null, note: unavailable > 0 ? `partial_missing_audio: ${unavailable} file(s) were not available` : null });
      return "sent";
    }

    // What kind of failure this is decides what happens next (see classify.ts): a bad address stops at once and waits
    // for a person; our own provider setup and rate limits do not use up the delivery's attempts; the rest back off.
    const detail = result.error || "send_failed";
    const kind = classifyFailure({ error: result.error, status: result.status });
    if (isPermanent(kind)) return await fail(withKind(kind, detail), { status: "abandoned" });
    if (kind === "provider_config") return await fail(withKind(kind, detail), { refund: true, status: "failed", retryInMinutes: PROVIDER_CONFIG_WAIT_MINUTES });
    if (kind === "rate_limited") return await fail(withKind(kind, detail), { refund: true, status: "failed", retryInMinutes: RATE_LIMIT_WAIT_MINUTES });
    return await fail(withKind("temporary", detail));
  } catch (err: any) {
    console.error(`music delivery for order ${orderId} threw:`, err?.message || err);
    return await fail(withKind("temporary", `exception: ${err?.message || "unknown"}`));
  }
}

// --------------------------------------------------------------------------------------------------------------
// Called from the places that already poll/reconcile a music order: gives a delivery another chance without
// ever creating anything new.
// --------------------------------------------------------------------------------------------------------------
export async function retryDelivery(deps: DeliveryDeps, orderId: string): Promise<ProcessOutcome | "done" | "not_verified"> {
  const row = await deps.store.getRow(orderId);
  if (!row) return "no_row";
  if (row.status === "sent" || row.status === "skipped" || row.status === "abandoned") return "done";

  if (row.status === "awaiting_payment") {
    if (new Date(row.next_attempt_at).getTime() > deps.now().getTime()) return "not_verified";
    const order = await deps.store.loadOrder(orderId);
    if (!order || order.paymentStatus !== "paid") return "not_verified";
    // The order says 'paid', but the artist can also mark an order paid by hand: ask Fapshi, do not assume.
    if (!(await deps.verifyFapshiPaid(orderId))) {
      await deps.store.deferVerification(orderId, iso(plusMinutes(deps.now(), VERIFY_RECHECK_MINUTES)));
      return "not_verified";
    }
    await deps.store.activate(orderId);
  }
  return processDelivery(deps, orderId);
}

// --------------------------------------------------------------------------------------------------------------
// Fan-requested resend (ownership of the order is checked by the caller BEFORE this runs)
// --------------------------------------------------------------------------------------------------------------
export type ResendResult = { result: "sent" | "queued" | "cooldown" | "not_eligible" | "no_email" };

export async function requestResend(deps: DeliveryDeps, orderId: string): Promise<ResendResult> {
  let row = await deps.store.getRow(orderId);

  if (!row || row.status === "awaiting_payment") {
    // No verified delivery on record: verify the ORIGINAL purchase with Fapshi before anything is sent. A row that
    // Fapshi already declined to confirm is left alone until its re-check time, so this endpoint cannot be used to
    // make the server hammer Fapshi.
    if (row && new Date(row.next_attempt_at).getTime() > deps.now().getTime()) return { result: "not_eligible" };
    const order = await deps.store.loadOrder(orderId);
    if (!order || order.paymentStatus !== "paid" || !order.hasMusicItems) return { result: "not_eligible" };
    const email = normalizeDeliveryEmail(order.customerEmail ?? row?.recipient_email);
    if (!email) return { result: "no_email" };
    if (!(await deps.verifyFapshiPaid(orderId))) {
      if (row) await deps.store.deferVerification(orderId, iso(plusMinutes(deps.now(), VERIFY_RECHECK_MINUTES)));
      return { result: "not_eligible" };
    }
    if (!row) await deps.store.insertAwaiting(orderId, email, "en");
    await deps.store.activate(orderId);
    row = await deps.store.getRow(orderId);
    if (!row) return { result: "not_eligible" };
    const outcome = await processDelivery(deps, orderId);
    return { result: outcome === "sent" ? "sent" : "queued" };
  }

  if (!isValidDeliveryEmail(row.recipient_email)) return { result: "no_email" };
  if (row.status === "skipped") return { result: "not_eligible" };

  if (row.status === "pending" || row.status === "sending") {
    // Already on its way; make sure something is driving it, but never queue a second email.
    const outcome = await processDelivery(deps, orderId);
    return { result: outcome === "sent" ? "sent" : "queued" };
  }

  // sent / failed / abandoned -> a deliberate, rate-limited new send.
  const restarted = await deps.store.restart(orderId, RESEND_COOLDOWN_SECONDS);
  if (!restarted) return { result: "cooldown" };
  const outcome = await processDelivery(deps, orderId);
  return { result: outcome === "sent" ? "sent" : "queued" };
}

// --------------------------------------------------------------------------------------------------------------
// Download link authorisation. The token is the ONLY credential; the order id alone grants nothing here.
// --------------------------------------------------------------------------------------------------------------
export async function authorizeDeliveryDownload(
  deps: DeliveryDeps,
  token: string,
  trackId: string
): Promise<{ path: string; fileName: string } | null> {
  const row = await deps.store.findByTokenHash(hashDeliveryToken(token));
  if (!row || row.status === "awaiting_payment" || row.status === "skipped") return null;
  if (!row.token_expires_at || new Date(row.token_expires_at).getTime() <= deps.now().getTime()) return null;

  const order = await deps.store.loadOrder(row.order_id);
  if (!order || order.paymentStatus !== "paid") return null;

  // The track must be one THIS order purchased (recomputed from the order's own items), have a protected file,
  // and still be downloadable per the artist's setting.
  const track = order.tracks.find((t) => t.id === trackId);
  if (!track || !track.path || !track.downloadEnabled) return null;
  return { path: track.path, fileName: mp3FileName(track.artistName || order.artistName, track.title) };
}

// --------------------------------------------------------------------------------------------------------------
// Reconciliation: a paid music order must never be missing from the delivery pipeline
// --------------------------------------------------------------------------------------------------------------
// Finds paid song/release orders that have no delivery row at all (the checkout-time insert failed AND the payment
// confirmation never ran its activation, or the order was paid before the feature existed) and brings each one
// through the SAME verified path a fan's own resend uses: Fapshi re-checked for THIS order's own transaction, a row
// created, activated, sent. An order Fapshi does not confirm (the artist can mark any of their orders paid by hand)
// is left with an 'awaiting_payment' row and a 24h re-check, so it is neither delivered nor re-asked every run.
export async function recoverPaidWithoutDelivery(deps: DeliveryDeps, limit: number, timeBudgetMs = Infinity): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const bump = (k: string) => (counts[k] = (counts[k] || 0) + 1);
  if (!deps.store.listPaidWithoutRow) return counts;
  const started = Date.now();
  for (const orderId of await deps.store.listPaidWithoutRow(limit)) {
    if (Date.now() - started > timeBudgetMs) break;
    try {
      const outcome = await requestResend(deps, orderId);
      bump(`recovered_${outcome.result}`);
      if (outcome.result === "not_eligible") {
        const order = await deps.store.loadOrder(orderId);
        const email = normalizeDeliveryEmail(order?.customerEmail);
        if (email) {
          await deps.store.insertAwaiting(orderId, email, "en");
          await deps.store.deferVerification(orderId, iso(plusMinutes(deps.now(), 24 * 60)));
        }
      }
    } catch (err) {
      console.error(`music delivery recovery threw for order ${orderId}:`, (err as Error)?.message || err);
      bump("recovered_error");
    }
  }
  return counts;
}

// --------------------------------------------------------------------------------------------------------------
// Administrator retry. Never touches the order, payment or earnings. A delivery that already went out is only
// re-sent when the caller says so explicitly, because that is a second email to the fan.
// --------------------------------------------------------------------------------------------------------------
export type AdminRetryResult = { result: "sent" | "queued" | "needs_confirmation" | "not_eligible" | "invalid_email" | "in_progress" | "not_found" };

export async function adminRetryDelivery(deps: DeliveryDeps, orderId: string, opts: { newEmail?: string | null; confirmResend?: boolean } = {}): Promise<AdminRetryResult> {
  const row = await deps.store.getRow(orderId);

  let newEmail: string | null = null;
  if (opts.newEmail !== undefined && opts.newEmail !== null && String(opts.newEmail).trim() !== "") {
    newEmail = normalizeDeliveryEmail(opts.newEmail);
    if (!newEmail) return { result: "invalid_email" };
  }

  if (!row) {
    const outcome = await requestResend(deps, orderId);
    return { result: outcome.result === "sent" ? "sent" : outcome.result === "queued" ? "queued" : "not_eligible" };
  }

  if (row.status === "sending") {
    // A live claim: let it finish (its lease expiry makes it claimable again by anyone, including this call).
    const outcome = await processDelivery(deps, orderId);
    return { result: outcome === "sent" ? "sent" : outcome === "not_claimed" ? "in_progress" : "queued" };
  }

  if (row.status === "awaiting_payment") {
    const order = await deps.store.loadOrder(orderId);
    if (!order || order.paymentStatus !== "paid" || !(await deps.verifyFapshiPaid(orderId))) return { result: "not_eligible" };
    if (newEmail && deps.store.adminRestart) await deps.store.adminRestart(orderId, newEmail);
    await deps.store.activate(orderId);
    const outcome = await processDelivery(deps, orderId);
    return { result: outcome === "sent" ? "sent" : "queued" };
  }

  if (row.status === "sent" && !opts.confirmResend) return { result: "needs_confirmation" };

  if (row.status === "pending") {
    if (newEmail && deps.store.adminRestart) await deps.store.adminRestart(orderId, newEmail);
    const outcome = await processDelivery(deps, orderId);
    return { result: outcome === "sent" ? "sent" : "queued" };
  }

  // sent / failed / abandoned / skipped: a deliberate new send. The restart also bumps token_version, which retires the
  // previous link and gives the provider a fresh idempotency key (the old one would be answered with the original send).
  if (!deps.store.adminRestart) return { result: "not_eligible" };
  const order = await deps.store.loadOrder(orderId);
  if (!order || order.paymentStatus !== "paid") return { result: "not_eligible" };
  const restarted = await deps.store.adminRestart(orderId, newEmail);
  if (!restarted) return { result: "in_progress" };
  const outcome = await processDelivery(deps, orderId);
  return { result: outcome === "sent" ? "sent" : "queued" };
}
