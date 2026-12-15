// Automatic MP3 delivery by email (src/lib/music/delivery). No database, no network, no real email: the engine's
// dependencies are replaced by an in-memory store that reproduces the SQL semantics of the migration (atomic claim,
// attempt fence, resend cooldown), a recording email sender, and a fake file store.
//   Run:  node scripts/tests/musicDelivery.test.mjs
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const results = [];
const check = (name, cond, detail = "") => {
  results.push({ name, pass: !!cond });
  if (!cond) console.log("  FAIL:", name, "|", detail);
};
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

const jiti = require("jiti")(import.meta.url, { alias: { "@": path.join(REPO, "src") }, interopDefault: true });
const E = jiti(path.join(REPO, "src/lib/music/delivery/engine.ts"));
const Em = jiti(path.join(REPO, "src/lib/music/delivery/email.ts"));
const Tk = jiti(path.join(REPO, "src/lib/music/delivery/token.ts"));
const Pl = jiti(path.join(REPO, "src/lib/music/delivery/plan.ts"));
const Tp = jiti(path.join(REPO, "src/lib/music/delivery/template.ts"));

const MB = 1024 * 1024;
const SECRET = "test-secret-test-secret-1234567890";
const SITE = "https://example.test";

// ---------------------------------------------------------------------------------------------------------------
// Test harness: world = orders + files + email outbox + store that mimics the migration's SQL
// ---------------------------------------------------------------------------------------------------------------
function makeWorld(opts = {}) {
  const w = {
    clock: new Date("2026-12-12T12:00:00Z"),
    rows: new Map(), // order_id -> row
    orders: new Map(),
    files: new Map(), // path -> { size, bytes? }
    sent: [], // every send() call
    sendResult: () => ({ ok: true, providerMessageId: "msg_1" }),
    fapshiPaid: new Map(), // order_id -> bool
    fapshiCalls: 0,
    reads: [],
    nextId: 1,
  };
  const ms = () => w.clock.getTime();
  const store = {
    async getRow(orderId) {
      const r = w.rows.get(orderId);
      return r ? { ...r } : null;
    },
    async insertAwaiting(orderId, email, locale) {
      if (w.rows.has(orderId)) return;
      w.rows.set(orderId, {
        id: `row-${w.nextId++}`, order_id: orderId, recipient_email: email, locale, status: "awaiting_payment", attempts: 0, attempts_floor: 0,
        next_attempt_at: w.clock.toISOString(), claimed_at: null, token_version: 1, token_hash: null, token_expires_at: null,
        sent_at: null, resend_count: 0, last_resend_at: null, attachment_mode: null, last_error: null, provider_message_id: null,
      });
    },
    async activate(orderId) {
      const r = w.rows.get(orderId);
      if (r && r.status === "awaiting_payment") { r.status = "pending"; r.next_attempt_at = new Date(ms() - 1000).toISOString(); }
    },
    async deferVerification(orderId, until) {
      const r = w.rows.get(orderId);
      if (r && r.status === "awaiting_payment") r.next_attempt_at = until;
    },
    // == claim_music_delivery
    async claim(orderId, leaseSeconds) {
      const r = w.rows.get(orderId);
      if (!r) return null;
      const due = (r.status === "pending" || r.status === "failed") && new Date(r.next_attempt_at).getTime() <= ms();
      const stale = r.status === "sending" && new Date(r.claimed_at).getTime() < ms() - leaseSeconds * 1000;
      if (!due && !stale) return null;
      r.status = "sending"; r.claimed_at = w.clock.toISOString(); r.attempts += 1;
      return { ...r };
    },
    // == restart_music_delivery
    async restart(orderId, cooldown) {
      const r = w.rows.get(orderId);
      if (!r || !["sent", "failed", "abandoned"].includes(r.status)) return null;
      const cut = ms() - cooldown * 1000;
      if (r.last_resend_at && new Date(r.last_resend_at).getTime() >= cut) return null;
      if (r.sent_at && new Date(r.sent_at).getTime() >= cut) return null;
      Object.assign(r, { status: "pending", attempts_floor: r.attempts, next_attempt_at: w.clock.toISOString(), claimed_at: null, token_version: r.token_version + 1, token_hash: null, token_expires_at: null, resend_count: r.resend_count + 1, last_resend_at: w.clock.toISOString(), last_error: null });
      return { ...r };
    },
    async setToken(rowId, hash, expiresAt) {
      for (const r of w.rows.values()) if (r.id === rowId) { r.token_hash = hash; r.token_expires_at = expiresAt; }
    },
    async complete(row, result) {
      const r = w.rows.get(row.order_id);
      if (!r || r.status !== "sending" || r.attempts !== row.attempts) return false; // the fence
      Object.assign(r, { status: "sent", sent_at: w.clock.toISOString(), attachment_mode: result.mode, provider_message_id: result.messageId, last_error: null, claimed_at: null });
      return true;
    },
    async release(row, result) {
      const r = w.rows.get(row.order_id);
      if (!r || r.status !== "sending" || r.attempts !== row.attempts) return;
      Object.assign(r, { status: result.status, attempts: result.refundAttempt ? Math.max(0, row.attempts - 1) : row.attempts, last_error: result.error, next_attempt_at: result.retryAt ?? w.clock.toISOString(), claimed_at: null });
    },
    async loadOrder(orderId) {
      const o = w.orders.get(orderId);
      return o ? { ...o, tracks: o.tracks.map((t) => ({ ...t })) } : null;
    },
    async findByTokenHash(hash) {
      for (const r of w.rows.values()) if (r.token_hash === hash) return { ...r };
      return null;
    },
    async listDue() { return []; },
  };
  const deps = {
    store,
    now: () => new Date(w.clock),
    tokenSecret: () => (opts.noSecret ? null : SECRET),
    siteUrl: () => SITE,
    async fileSize(p) { return w.files.get(p)?.size ?? null; },
    async readFile(p) { w.reads.push(p); const f = w.files.get(p); if (!f) return null; return f.bytes ?? Buffer.alloc(Math.min(f.size, 64), 7); },
    async send(input) { w.sent.push(input); return w.sendResult(input); },
    async verifyFapshiPaid(orderId) { w.fapshiCalls++; return !!w.fapshiPaid.get(orderId); },
  };
  w.deps = deps;
  w.store = store;
  w.addOrder = (id, over = {}) => {
    const tracks = over.tracks ?? [{ id: "11111111-1111-4111-8111-111111111111", title: "My Era", artistName: "Jay Kay", path: "u1/full-1.mp3", downloadEnabled: true }];
    for (const t of tracks) if (!w.files.has(t.path)) w.files.set(t.path, { size: 4 * MB });
    w.orders.set(id, { id, paymentStatus: "paid", customerEmail: "Fan@Example.com", artistName: "Jay Kay", replyTo: "jay@example.com", hasMusicItems: true, ...over, tracks });
    return w.orders.get(id);
  };
  return w;
}
const advance = (w, minutes) => { w.clock = new Date(w.clock.getTime() + minutes * 60_000); };
const ORDER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";

// ---------------------------------------------------------------------------------------------------------------
// 1. Pure helpers
// ---------------------------------------------------------------------------------------------------------------
check("email: plain address is valid and lower-cased", Em.normalizeDeliveryEmail("  Fan@Example.COM ") === "fan@example.com");
for (const bad of ["", "   ", "nope", "a@b", "a@@b.com", "a b@c.com", "a@b..com", "a@.com", "a@b.com,c@d.com", "<x@y.com>", "x".repeat(65) + "@y.com", null, undefined, 5]) {
  check(`email: rejects ${JSON.stringify(bad)?.slice(0, 30)}`, Em.normalizeDeliveryEmail(bad) === null);
}
check("email: no helper exists that would reveal any part of a stored address", typeof Em.maskEmail === "undefined");

const tokA = Tk.deriveDeliveryToken(SECRET, "row-1", 1);
check("token: deterministic for the same row+version (a retry rebuilds the identical email)", tokA === Tk.deriveDeliveryToken(SECRET, "row-1", 1));
check("token: differs per version and per row", tokA !== Tk.deriveDeliveryToken(SECRET, "row-1", 2) && tokA !== Tk.deriveDeliveryToken(SECRET, "row-2", 1));
check("token: differs per secret", tokA !== Tk.deriveDeliveryToken(SECRET + "x", "row-1", 1));
check("token: 43-char url-safe string that passes the shape check", Tk.looksLikeDeliveryToken(tokA) && tokA.length === 43);
check("token: hash is hex sha256 and is not the token", /^[0-9a-f]{64}$/.test(Tk.hashDeliveryToken(tokA)) && Tk.hashDeliveryToken(tokA) !== tokA);
check("token: shape check rejects uuids, empty and path tricks", !Tk.looksLikeDeliveryToken(ORDER) && !Tk.looksLikeDeliveryToken("") && !Tk.looksLikeDeliveryToken("../" + tokA.slice(3)));
check("token: secret falls back to the service-role key, and is null when neither is set", Tk.deliveryTokenSecret({ SUPABASE_SERVICE_ROLE_KEY: "k".repeat(40) }) !== null && Tk.deliveryTokenSecret({}) === null);
check("token: a dedicated secret wins over the service-role key", Tk.deliveryTokenSecret({ MUSIC_DELIVERY_TOKEN_SECRET: "m".repeat(20), SUPABASE_SERVICE_ROLE_KEY: "k".repeat(40) }) === "m".repeat(20));

check("budget: limit is exactly 20 MB", Pl.MAX_ATTACHMENT_BYTES === 20 * MB);
check("budget: under the limit attaches everything", JSON.stringify(Pl.planAttachments([{ id: "a", size: 5 * MB }, { id: "b", size: 5 * MB }])) === JSON.stringify({ attach: ["a", "b"], linkOnly: [] }));
check("budget: exactly 20 MB still attaches", Pl.planAttachments([{ id: "a", size: 20 * MB }]).attach.length === 1);
check("budget: 20 MB + 1 byte goes link-only", Pl.planAttachments([{ id: "a", size: 20 * MB + 1 }]).linkOnly[0] === "a");
check("budget: a too-big track is skipped but a later small one still fits", JSON.stringify(Pl.planAttachments([{ id: "a", size: 12 * MB }, { id: "b", size: 12 * MB }, { id: "c", size: 6 * MB }])) === JSON.stringify({ attach: ["a", "c"], linkOnly: ["b"] }));
check("budget: an unknown size is never attached", Pl.planAttachments([{ id: "a", size: null }]).linkOnly[0] === "a");
check("budget: mode labels", Pl.attachmentModeFor(2, 2) === "attached" && Pl.attachmentModeFor(1, 2) === "partial" && Pl.attachmentModeFor(0, 2) === "link_only");

// ---------------------------------------------------------------------------------------------------------------
// 2. Successful purchase
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld();
  w.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "Fan@Example.com", "fr");
  const row0 = await w.store.getRow(ORDER);
  check("checkout: row is created 'awaiting_payment' with the fan's locale and normalised address", row0.status === "awaiting_payment" && row0.locale === "fr" && row0.recipient_email === "fan@example.com");
  check("checkout: an invalid address registers nothing", (await (async () => { const w2 = makeWorld(); await E.registerDeliveryAtCheckout(w2.deps, ORDER, "bad", "en"); return w2.rows.size; })()) === 0);

  check("unverified: processDelivery on an awaiting_payment row sends nothing", (await E.processDelivery(w.deps, ORDER)) === "not_claimed" && w.sent.length === 0 && w.reads.length === 0);

  check("verified: activation reports activated", (await E.activateVerifiedDelivery(w.deps, ORDER)) === "activated");
  const outcome = await E.processDelivery(w.deps, ORDER);
  const row = await w.store.getRow(ORDER);
  check("success: delivery is sent exactly once", outcome === "sent" && w.sent.length === 1 && row.status === "sent" && row.attempts === 1);
  const mail = w.sent[0];
  check("success: goes to the checkout address only", mail.to === "fan@example.com");
  check("success: French fan gets the French subject", mail.subject === "Votre achat musical est prêt — My Era", mail.subject);
  check("success: the full MP3 is attached, once, with a clean file name", mail.attachments.length === 1 && mail.attachments[0].filename === "Jay Kay - My Era.mp3");
  check("success: only the PROTECTED file path is ever read (never a preview)", w.reads.length === 1 && w.reads[0] === "u1/full-1.mp3");
  check("success: html names the artist and the song, and says it is attached", mail.html.includes("My Era") && mail.html.includes("Jay Kay") && mail.html.includes("joint"));
  check("success: html carries the Ringo branding", mail.html.includes("RINGO CONNECT") && mail.html.includes("Ringo Connect"));
  check("success: fallback link uses a token, never the order id", mail.html.includes(`${SITE}/api/music/delivery/`) && !mail.html.includes(ORDER));
  check("success: no storage path or signed URL appears in the email", !mail.html.includes("full-1.mp3") && !/supabase|token=|signed/i.test(mail.html));
  check("success: provider idempotency key is stable for this send", mail.idempotencyKey === `music-delivery-${row.id}-v1`);
  check("success: replies go to the artist's own inbox", mail.replyTo === "jay@example.com");
  check("success: attachment mode recorded", row.attachment_mode === "attached" && row.provider_message_id === "msg_1");
  check("success: a second trigger after sent sends nothing more", (await E.processDelivery(w.deps, ORDER)) === "not_claimed" && w.sent.length === 1);
  check("success: retryDelivery on a sent row is a no-op", (await E.retryDelivery(w.deps, ORDER)) === "done" && w.sent.length === 1);

  const w3 = makeWorld(); w3.addOrder(ORDER); await E.registerDeliveryAtCheckout(w3.deps, ORDER, "fan@example.com", "en");
  await E.activateVerifiedDelivery(w3.deps, ORDER); await E.processDelivery(w3.deps, ORDER);
  check("success: English fan gets the English subject", w3.sent[0].subject === "Your music purchase is ready — My Era", w3.sent[0].subject);
  check("success: english copy says the MP3 is attached", w3.sent[0].html.includes("Your MP3 is attached to this email.") && w3.sent[0].html.includes("Download Your Music"));
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Failed / unpaid payments never deliver
// ---------------------------------------------------------------------------------------------------------------
{
  // a) payment never verified -> row stays awaiting_payment forever
  const w = makeWorld(); w.addOrder(ORDER, { paymentStatus: "pending" });
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "fan@example.com", "en");
  for (let i = 0; i < 3; i++) await E.processDelivery(w.deps, ORDER);
  check("failed payment: nothing sent, no file read", w.sent.length === 0 && w.reads.length === 0);
  check("failed payment: retryDelivery does not activate an unpaid order", (await E.retryDelivery(w.deps, ORDER)) === "not_verified" && (await w.store.getRow(ORDER)).status === "awaiting_payment");

  // b) defence in depth: even a pending row is refused if the order is not paid
  const w2 = makeWorld(); w2.addOrder(ORDER, { paymentStatus: "pending" });
  await E.registerDeliveryAtCheckout(w2.deps, ORDER, "fan@example.com", "en");
  await w2.store.activate(ORDER);
  const out = await E.processDelivery(w2.deps, ORDER);
  const r2 = await w2.store.getRow(ORDER);
  check("defence in depth: pending row on an unpaid order sends nothing", out === "not_ready" && w2.sent.length === 0 && w2.reads.length === 0);
  check("defence in depth: that refusal does not burn an attempt", r2.attempts === 0 && r2.status === "pending");

  // c) the artist hand-marked the order paid but Fapshi never confirmed: no delivery
  const w3 = makeWorld(); w3.addOrder(ORDER, { paymentStatus: "paid" });
  await E.registerDeliveryAtCheckout(w3.deps, ORDER, "fan@example.com", "en");
  w3.fapshiPaid.set(ORDER, false);
  check("hand-marked paid, Fapshi says no: not delivered", (await E.retryDelivery(w3.deps, ORDER)) === "not_verified" && w3.sent.length === 0);
  const calls = w3.fapshiCalls;
  await E.retryDelivery(w3.deps, ORDER); await E.retryDelivery(w3.deps, ORDER);
  check("hand-marked paid: Fapshi is not re-asked on every poll (throttled)", w3.fapshiCalls === calls);
  advance(w3, 16);
  w3.fapshiPaid.set(ORDER, true);
  check("hand-marked paid: once Fapshi confirms, delivery happens", (await E.retryDelivery(w3.deps, ORDER)) === "sent" && w3.sent.length === 1);

  // d) crash between 'paid' and activation: the poll recovers it after re-verifying
  const w4 = makeWorld(); w4.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w4.deps, ORDER, "fan@example.com", "en");
  w4.fapshiPaid.set(ORDER, true);
  check("crash before activation: next poll re-verifies and delivers", (await E.retryDelivery(w4.deps, ORDER)) === "sent" && w4.sent.length === 1 && w4.fapshiCalls === 1);

  // e) no secret configured: fail closed
  const w5 = makeWorld({ noSecret: true }); w5.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w5.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w5.deps, ORDER);
  check("no token secret: fails closed, sends nothing, claims nothing", (await E.processDelivery(w5.deps, ORDER)) === "misconfigured" && w5.sent.length === 0 && (await w5.store.getRow(ORDER)).attempts === 0);

  // f) order created before this feature (no checkout row): activation builds it from the order
  const w6 = makeWorld(); w6.addOrder(ORDER);
  check("older order without a row: verified activation creates it", (await E.activateVerifiedDelivery(w6.deps, ORDER)) === "activated" && (await E.processDelivery(w6.deps, ORDER)) === "sent");
  const w7 = makeWorld(); w7.addOrder(ORDER, { customerEmail: null });
  check("order with no email: not applicable, nothing sent", (await E.activateVerifiedDelivery(w7.deps, ORDER)) === "not_applicable" && w7.sent.length === 0);
  const w8 = makeWorld(); w8.addOrder(ORDER, { hasMusicItems: false, tracks: [] });
  check("ticket/merch-only order: not applicable", (await E.activateVerifiedDelivery(w8.deps, ORDER)) === "not_applicable" && w8.sent.length === 0);
}

// ---------------------------------------------------------------------------------------------------------------
// 4. Duplicate events
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld(); w.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "fan@example.com", "en");
  // Several overlapping polls all see the order as "just verified" at once.
  await Promise.all([1, 2, 3, 4, 5].map(async () => { if ((await E.activateVerifiedDelivery(w.deps, ORDER)) === "activated") await E.processDelivery(w.deps, ORDER); }));
  check("duplicate events: five concurrent confirmations send exactly one email", w.sent.length === 1, `sent=${w.sent.length}`);
  check("duplicate events: one claim, one attempt", (await w.store.getRow(ORDER)).attempts === 1);
  await Promise.all([E.retryDelivery(w.deps, ORDER), E.retryDelivery(w.deps, ORDER), E.processDelivery(w.deps, ORDER)]);
  check("duplicate events: later polls and cron overlaps add nothing", w.sent.length === 1);

  // registering twice (retry of checkout) never overwrites an existing row
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "other@example.com", "fr");
  check("duplicate events: a second checkout registration never overwrites the stored address", (await w.store.getRow(ORDER)).recipient_email === "fan@example.com");
}

// ---------------------------------------------------------------------------------------------------------------
// 5. Email failures and retries
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld(); w.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "fan@example.com", "en");
  await E.activateVerifiedDelivery(w.deps, ORDER);
  w.sendResult = () => ({ ok: false, error: "provider_error_503" });
  check("provider outage: first attempt fails", (await E.processDelivery(w.deps, ORDER)) === "failed");
  let row = await w.store.getRow(ORDER);
  check("provider outage: row is 'failed' with the error and a future retry time", row.status === "failed" && row.last_error === "temporary: provider_error_503" && new Date(row.next_attempt_at) > w.clock);
  check("provider outage: an immediate re-poll does not retry (backoff)", (await E.retryDelivery(w.deps, ORDER)) === "not_claimed" && w.sent.length === 1);

  advance(w, 2); // past the 1 minute backoff
  w.sendResult = () => ({ ok: true, providerMessageId: "msg_ok" });
  check("retry: after the backoff the poll delivers", (await E.retryDelivery(w.deps, ORDER)) === "sent");
  row = await w.store.getRow(ORDER);
  check("retry: the retry reused the same row (no new purchase) and succeeded on attempt 2", row.status === "sent" && row.attempts === 2 && w.rows.size === 1);
  check("retry: both attempts used the SAME provider idempotency key and byte-identical html", w.sent.length === 2 && w.sent[0].idempotencyKey === w.sent[1].idempotencyKey && w.sent[0].html === w.sent[1].html);
  check("retry: delivered mail is not sent a third time", (await E.retryDelivery(w.deps, ORDER)) === "done" && w.sent.length === 2);
}
{
  // provider not configured: waits without burning attempts
  const w = makeWorld(); w.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w.deps, ORDER);
  w.sendResult = () => ({ ok: false, error: "provider_not_configured" });
  for (let i = 0; i < 12; i++) { await E.processDelivery(w.deps, ORDER); advance(w, 61); }
  const row = await w.store.getRow(ORDER);
  check("provider not configured: never abandoned however long it lasts", row.status === "failed" && row.attempts === 0, JSON.stringify(row));
  w.sendResult = () => ({ ok: true, providerMessageId: "m" });
  check("provider not configured: delivers as soon as it is configured", (await E.processDelivery(w.deps, ORDER)) === "sent");
}
{
  // persistent failure is abandoned after the attempt cap
  const w = makeWorld(); w.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w.deps, ORDER);
  w.sendResult = () => ({ ok: false, error: "provider_error_500" });
  let last;
  for (let i = 0; i < E.DELIVERY_MAX_ATTEMPTS + 2; i++) { last = await E.processDelivery(w.deps, ORDER); advance(w, 60 * 25); }
  const row = await w.store.getRow(ORDER);
  check("persistent failure: abandoned after the attempt cap", row.status === "abandoned" && row.attempts === E.DELIVERY_MAX_ATTEMPTS, JSON.stringify(row));
  check("persistent failure: stops sending once abandoned", w.sent.length === E.DELIVERY_MAX_ATTEMPTS, `sent=${w.sent.length}`);
  check("persistent failure: an abandoned row is left alone by polls", (await E.retryDelivery(w.deps, ORDER)) === "done");

  // suppressed address: abandoned immediately (retrying a bounced address is pointless)
  const w2 = makeWorld(); w2.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w2.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w2.deps, ORDER);
  w2.sendResult = () => ({ ok: false, error: "all_recipients_suppressed" });
  check("suppressed address: abandoned on the first attempt", (await E.processDelivery(w2.deps, ORDER)) === "abandoned" && (await w2.store.getRow(ORDER)).status === "abandoned");

  // a send that throws is recorded as a failure, not lost
  const w3 = makeWorld(); w3.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w3.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w3.deps, ORDER);
  w3.sendResult = () => { throw new Error("socket hang up"); };
  const origErr = console.error; console.error = () => {};
  const thrown = await E.processDelivery(w3.deps, ORDER);
  console.error = origErr;
  check("thrown send: recorded as failed with a retry time", thrown === "failed" && (await w3.store.getRow(ORDER)).status === "failed");
}
{
  // a worker dies mid-send: the lease expires and the replacement rebuilds the identical email under the same key
  const w = makeWorld(); w.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w.deps, ORDER);
  const dead = await w.store.claim(ORDER, E.DELIVERY_LEASE_SECONDS); // claims, then "crashes" before doing anything
  check("crashed worker: row is held 'sending'", dead.status === "sending");
  check("crashed worker: nobody else can take it while the lease is live", (await E.processDelivery(w.deps, ORDER)) === "not_claimed" && w.sent.length === 0);
  advance(w, 6);
  check("crashed worker: after the lease the next poll takes over and delivers", (await E.processDelivery(w.deps, ORDER)) === "sent" && w.sent.length === 1);
  const stale = await w.store.complete(dead, { mode: "attached", messageId: "late" });
  check("crashed worker: the dead worker's late write is fenced out", stale === false && (await w.store.getRow(ORDER)).provider_message_id === "msg_1");
}

// ---------------------------------------------------------------------------------------------------------------
// 6. Attachment size handling
// ---------------------------------------------------------------------------------------------------------------
{
  const big = { id: T1, title: "Long One", artistName: "Jay Kay", path: "u1/big.mp3", downloadEnabled: true };
  const w = makeWorld(); w.addOrder(ORDER, { tracks: [big] }); w.files.set("u1/big.mp3", { size: 22 * MB });
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w.deps, ORDER);
  await E.processDelivery(w.deps, ORDER);
  check("oversize: nothing is attached and the file is never loaded into memory", w.sent[0].attachments.length === 0 && w.reads.length === 0);
  check("oversize: the secure link carries the delivery and the email says so", w.sent[0].html.includes("/api/music/delivery/") && w.sent[0].html.includes("too large"));
  check("oversize: recorded as link_only", (await w.store.getRow(ORDER)).attachment_mode === "link_only");

  // listing says small, bytes are big: re-checked on the real bytes
  const w2 = makeWorld(); w2.addOrder(ORDER, { tracks: [big] }); w2.files.set("u1/big.mp3", { size: 5 * MB, bytes: Buffer.alloc(21 * MB, 1) });
  await E.registerDeliveryAtCheckout(w2.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w2.deps, ORDER); await E.processDelivery(w2.deps, ORDER);
  check("oversize: bytes larger than the listing claimed are not attached", w2.sent[0].attachments.length === 0 && (await w2.store.getRow(ORDER)).attachment_mode === "link_only");

  // unreadable file degrades to a link, it does not fail the delivery
  const w3 = makeWorld(); w3.addOrder(ORDER, { tracks: [big] }); w3.files.set("u1/big.mp3", { size: 5 * MB }); w3.deps.readFile = async () => null;
  await E.registerDeliveryAtCheckout(w3.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w3.deps, ORDER);
  check("unreadable file: still delivered, as a link", (await E.processDelivery(w3.deps, ORDER)) === "sent" && w3.sent[0].attachments.length === 0);

  // release: three 8 MB tracks -> two fit in 20 MB, the third is a link
  const tracks = [T1, T2, "33333333-3333-4333-8333-333333333333"].map((id, i) => ({ id, title: `Song ${i + 1}`, artistName: "Jay Kay", path: `u1/s${i + 1}.mp3`, downloadEnabled: true }));
  const w4 = makeWorld(); w4.addOrder(ORDER, { tracks }); for (const t of tracks) w4.files.set(t.path, { size: 8 * MB });
  await E.registerDeliveryAtCheckout(w4.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w4.deps, ORDER); await E.processDelivery(w4.deps, ORDER);
  check("release: two tracks attached, the third falls back to a link", w4.sent[0].attachments.length === 2 && (await w4.store.getRow(ORDER)).attachment_mode === "partial");
  check("release: every track gets its own secure link", tracks.every((t) => w4.sent[0].html.includes(`/${t.id}`)));
  check("release: subject names the first track and the count", w4.sent[0].subject === "Your music purchase is ready — Song 1 (+2)", w4.sent[0].subject);

  // the artist disabled downloads on a track: honoured
  const mixed = [{ ...tracks[0] }, { ...tracks[1], downloadEnabled: false }];
  const w5 = makeWorld(); w5.addOrder(ORDER, { tracks: mixed }); for (const t of mixed) w5.files.set(t.path, { size: 3 * MB });
  await E.registerDeliveryAtCheckout(w5.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w5.deps, ORDER); await E.processDelivery(w5.deps, ORDER);
  check("download disabled: that track is neither attached nor linked", w5.sent[0].attachments.length === 1 && !w5.sent[0].html.includes(T2) && !w5.reads.includes(mixed[1].path));
  const w6 = makeWorld(); w6.addOrder(ORDER, { tracks: [{ ...tracks[0], downloadEnabled: false }] });
  await E.registerDeliveryAtCheckout(w6.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w6.deps, ORDER);
  check("download disabled on everything: skipped, nothing sent", (await E.processDelivery(w6.deps, ORDER)) === "skipped" && w6.sent.length === 0 && (await w6.store.getRow(ORDER)).status === "skipped");
}

// ---------------------------------------------------------------------------------------------------------------
// 7. Secure download link
// ---------------------------------------------------------------------------------------------------------------
{
  const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const w = makeWorld(); w.addOrder(ORDER);
  w.addOrder(OTHER, { tracks: [{ id: T2, title: "Someone Else's Song", artistName: "Other", path: "u2/other.mp3", downloadEnabled: true }] });
  for (const id of [ORDER, OTHER]) { await E.registerDeliveryAtCheckout(w.deps, id, `${id.slice(0, 4)}@example.com`, "en"); await E.activateVerifiedDelivery(w.deps, id); await E.processDelivery(w.deps, id); }
  const rowA = await w.store.getRow(ORDER), rowB = await w.store.getRow(OTHER);
  const tokenA = Tk.deriveDeliveryToken(SECRET, rowA.id, rowA.token_version);
  const tokenB = Tk.deriveDeliveryToken(SECRET, rowB.id, rowB.token_version);
  const auth = (t, tr) => E.authorizeDeliveryDownload(w.deps, t, tr);

  const ok = await auth(tokenA, T1);
  check("download: the right token + the purchased track works", ok && ok.path === "u1/full-1.mp3" && ok.fileName === "Jay Kay - My Era.mp3");
  check("download: the order id is not a credential", (await auth(ORDER, T1)) === null);
  check("download: the same token cannot fetch another customer's track", (await auth(tokenA, T2)) === null);
  check("download: another customer's token cannot fetch this track", (await auth(tokenB, T1)) === null);
  check("download: a made-up token is refused", (await auth(Tk.deriveDeliveryToken(SECRET, "nope", 1), T1)) === null);
  check("download: a track id that is not in the order is refused", (await auth(tokenA, "99999999-9999-4999-8999-999999999999")) === null);

  advance(w, 60 * 24 * 31);
  check("download: an expired link is refused", (await auth(tokenA, T1)) === null);
  advance(w, -60 * 24 * 31);

  w.orders.get(ORDER).paymentStatus = "pending";
  check("download: refused if the order is no longer paid", (await auth(tokenA, T1)) === null);
  w.orders.get(ORDER).paymentStatus = "paid";

  w.orders.get(ORDER).tracks[0].downloadEnabled = false;
  check("download: refused once the artist disables downloads", (await auth(tokenA, T1)) === null);
  w.orders.get(ORDER).tracks[0].downloadEnabled = true;

  check("download: a track with no protected file is never served", (await (async () => { w.orders.get(ORDER).tracks[0].path = ""; const r = await auth(tokenA, T1); w.orders.get(ORDER).tracks[0].path = "u1/full-1.mp3"; return r; })()) === null);

  const aw = makeWorld(); aw.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(aw.deps, ORDER, "fan@example.com", "en");
  const rowAw = await aw.store.getRow(ORDER);
  await aw.store.setToken(rowAw.id, Tk.hashDeliveryToken("x".repeat(43)), new Date(aw.clock.getTime() + 1e9).toISOString());
  check("download: an unverified (awaiting_payment) delivery never serves a file", (await E.authorizeDeliveryDownload(aw.deps, "x".repeat(43), T1)) === null);
}

// ---------------------------------------------------------------------------------------------------------------
// 8. Resend
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld(); w.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w.deps, ORDER); await E.processDelivery(w.deps, ORDER);
  const before = await w.store.getRow(ORDER);
  const oldToken = Tk.deriveDeliveryToken(SECRET, before.id, before.token_version);
  const orderBefore = JSON.stringify(w.orders.get(ORDER));

  let r = await E.requestResend(w.deps, ORDER);
  check("resend: refused inside the cooldown after the original send, and the result carries no address at all", r.result === "cooldown" && w.sent.length === 1 && Object.keys(r).join() === "result");
  advance(w, 6);
  r = await E.requestResend(w.deps, ORDER);
  check("resend: after the cooldown it sends a second email", r.result === "sent" && w.sent.length === 2);
  check("resend: to the stored address, whatever the request", w.sent[1].to === "fan@example.com");
  check("resend: a NEW provider idempotency key (otherwise the provider would swallow it)", w.sent[1].idempotencyKey !== w.sent[0].idempotencyKey);
  check("resend: it never touches the order, payment, or creates rows", JSON.stringify(w.orders.get(ORDER)) === orderBefore && w.rows.size === 1);
  check("resend: the previous download link is retired", (await E.authorizeDeliveryDownload(w.deps, oldToken, T1)) === null);
  const after = await w.store.getRow(ORDER);
  check("resend: the new link works", (await E.authorizeDeliveryDownload(w.deps, Tk.deriveDeliveryToken(SECRET, after.id, after.token_version), T1)) !== null);
  r = await E.requestResend(w.deps, ORDER);
  check("resend: hammering it is blocked by the cooldown", r.result === "cooldown" && w.sent.length === 2);
  check("resend: a failed resend does not lose the original purchase", (await w.store.getRow(ORDER)).resend_count === 1);

  // resend while a delivery is already in flight never queues a second email
  const w2 = makeWorld(); w2.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w2.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w2.deps, ORDER);
  await w2.store.claim(ORDER, 300);
  const q = await E.requestResend(w2.deps, ORDER);
  check("resend: while a send is in flight it queues nothing new", q.result === "queued" && w2.sent.length === 0);

  // an order with no verified delivery: Fapshi is asked again, and a "no" means no email
  const w3 = makeWorld(); w3.addOrder(ORDER);
  w3.fapshiPaid.set(ORDER, false);
  check("resend: an unverifiable purchase is not eligible and sends nothing", (await E.requestResend(w3.deps, ORDER)).result === "not_eligible" && w3.sent.length === 0);
  w3.fapshiPaid.set(ORDER, true);
  check("resend: an older, Fapshi-verified purchase is delivered", (await E.requestResend(w3.deps, ORDER)).result === "sent" && w3.sent.length === 1);

  // a row Fapshi declined to confirm is not re-checked on every resend click
  const wt = makeWorld(); wt.addOrder(ORDER); await E.registerDeliveryAtCheckout(wt.deps, ORDER, "fan@example.com", "en"); wt.fapshiPaid.set(ORDER, false);
  await E.requestResend(wt.deps, ORDER); const callsAfterFirst = wt.fapshiCalls;
  await E.requestResend(wt.deps, ORDER); await E.requestResend(wt.deps, ORDER);
  check("resend: repeated requests on an unconfirmed purchase do not re-query Fapshi", callsAfterFirst === 1 && wt.fapshiCalls === 1 && wt.sent.length === 0, `calls=${wt.fapshiCalls}`);

  const w4 = makeWorld(); w4.addOrder(ORDER, { paymentStatus: "pending" }); w4.fapshiPaid.set(ORDER, true);
  check("resend: an unpaid order is not eligible even if asked", (await E.requestResend(w4.deps, ORDER)).result === "not_eligible" && w4.sent.length === 0);
  const w5 = makeWorld(); w5.addOrder(ORDER, { customerEmail: null }); w5.fapshiPaid.set(ORDER, true);
  check("resend: no address on the purchase -> no_email", (await E.requestResend(w5.deps, ORDER)).result === "no_email" && w5.sent.length === 0);
  const w6 = makeWorld(); w6.addOrder(ORDER, { hasMusicItems: false, tracks: [] }); w6.fapshiPaid.set(ORDER, true);
  check("resend: a ticket-only order is not eligible", (await E.requestResend(w6.deps, ORDER)).result === "not_eligible");
}

{
  // The previous link is dead the instant a resend is accepted, not merely once the next send overwrites it.
  const w = makeWorld(); w.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w.deps, ORDER); await E.processDelivery(w.deps, ORDER);
  const r0 = await w.store.getRow(ORDER);
  const oldTok = Tk.deriveDeliveryToken(SECRET, r0.id, r0.token_version);
  check("resend: old link works before the resend", (await E.authorizeDeliveryDownload(w.deps, oldTok, T1)) !== null);
  advance(w, 6);
  await w.store.restart(ORDER, 300); // accepted, but no send claimed yet
  check("resend: old link is rejected immediately after restart, before any new send", (await E.authorizeDeliveryDownload(w.deps, oldTok, T1)) === null);

  // Stale worker from an earlier cycle can never overwrite a later cycle (attempts is monotonic).
  const w2 = makeWorld(); w2.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w2.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w2.deps, ORDER);
  const staleA = await w2.store.claim(ORDER, 300); // attempts 1, then hangs
  advance(w2, 6);
  await E.processDelivery(w2.deps, ORDER); // B takes over (attempts 2) and sends
  advance(w2, 6);
  await w2.store.restart(ORDER, 300); // new cycle
  const cC = await w2.store.claim(ORDER, 300); // C, attempts 3, now 'sending'
  check("stale worker: attempts never resets, so a new cycle gets a new fence value", staleA.attempts === 1 && cC.attempts === 3, `${staleA.attempts}/${cC.attempts}`);
  check("stale worker: the hung worker from the old cycle cannot overwrite the new cycle", (await w2.store.complete(staleA, { mode: "attached", messageId: "stale" })) === false && (await w2.store.getRow(ORDER)).status === "sending");
  // A resend after a long failure history gets a fresh retry budget.
  const w3 = makeWorld(); w3.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w3.deps, ORDER, "fan@example.com", "en"); await E.activateVerifiedDelivery(w3.deps, ORDER);
  w3.sendResult = () => ({ ok: false, error: "provider_error_500" });
  for (let i = 0; i < E.DELIVERY_MAX_ATTEMPTS; i++) { await E.processDelivery(w3.deps, ORDER); advance(w3, 60 * 25); }
  check("resend budget: a delivery abandoned after the cap", (await w3.store.getRow(ORDER)).status === "abandoned");
  w3.sendResult = () => ({ ok: false, error: "provider_error_500" });
  await E.requestResend(w3.deps, ORDER);
  check("resend budget: a fan resend of an abandoned delivery is retried (fresh cycle), not instantly re-abandoned", (await w3.store.getRow(ORDER)).status === "failed");
}

// ---------------------------------------------------------------------------------------------------------------
// 9. Email template
// ---------------------------------------------------------------------------------------------------------------
{
  const html = Tp.renderMusicDeliveryEmail({ locale: "en", artistName: "<b>Jay</b>", mode: "attached", tracks: [{ id: T1, title: 'A "Song" <script>', url: "https://x.test/a?b=1&c=2" }] });
  check("template: user-supplied text is escaped", !html.includes("<script>") && !html.includes("<b>Jay</b>") && html.includes("&lt;script&gt;"));
  check("template: link query ampersands are escaped", html.includes("b=1&amp;c=2"));
  check("template: file names cannot carry path or header characters", Tp.mp3FileName("A/B", 'C:\\"D"\r\nE') === "A B - C D E.mp3", Tp.mp3FileName("A/B", 'C:\\"D"\r\nE'));
  check("template: link-only wording differs from attached wording", Tp.renderMusicDeliveryEmail({ locale: "en", artistName: "A", mode: "link_only", tracks: [{ id: T1, title: "T", url: "https://x.test" }] }).includes("too large"));
}

// ---------------------------------------------------------------------------------------------------------------
// 10. Static wiring: the places that must (and must not) reference delivery
// ---------------------------------------------------------------------------------------------------------------
{
  const sql = read("supabase/migrations/2026-12-12_music_delivery_emails.sql");
  const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
  check("sql: creates only the new table and two functions", (code.match(/create table/gi) || []).length === 1 && /create table if not exists music_delivery_emails/.test(code) && (code.match(/create or replace function/gi) || []).length === 2);
  check("sql: purely additive — no drop/alter/delete/truncate/update of existing objects", !/\b(drop|truncate|delete\s+from)\b/i.test(code) && !/alter\s+table\s+(?!music_delivery_emails)/i.test(code) && !/update\s+(?!music_delivery_emails)/i.test(code.replace(/update music_delivery_emails/gi, "")));
  check("sql: one delivery per order", /order_id uuid not null unique references music_orders\(id\) on delete cascade/.test(code));
  check("sql: RLS on, no policies, privileges revoked from anon/authenticated", /enable row level security/.test(code) && !/create policy/i.test(code) && /revoke all on table music_delivery_emails from public, anon, authenticated, service_role/.test(code));
  check("sql: service_role has explicit table privileges (select/insert/update/delete) and nobody else is granted any", /grant select, insert, update, delete on table music_delivery_emails to service_role/.test(code) && (code.match(/grant [^;]* on table music_delivery_emails to [a-z_, ]+/g) || []).every((g) => /to service_role$/.test(g.trim())));
  check("sql: every privilege the server code uses on the table is covered by that grant", /\.(select|insert|upsert|update)\(/.test(read("src/lib/music/delivery/deps.ts")) && !/\.delete\(|truncate/i.test(read("src/lib/music/delivery/deps.ts")));
  check("sql: functions are service-role only", /revoke all on function claim_music_delivery\(uuid, int\) from public, anon, authenticated/.test(code) && /grant execute on function claim_music_delivery\(uuid, int\) to service_role/.test(code) && /grant execute on function restart_music_delivery\(uuid, int\) to service_role/.test(code));
  check("sql: claim never returns awaiting_payment rows", /status in \('pending', 'failed'\) and next_attempt_at <= now\(\)/.test(code) && !/claim_music_delivery[\s\S]*awaiting_payment[\s\S]*returning/.test(code.split("restart_music_delivery")[0].replace(/check \(status in[^)]*\)/, "")));
  check("sql: only the hash of the link token is stored", /token_hash text/.test(code) && !/\btoken text/.test(code));
  check("sql: restart retires the old link at once and keeps attempts monotonic", /token_hash = null/.test(code) && /attempts_floor = attempts/.test(code) && !/attempts = 0/.test(code));
  check("sql: functions use the CTE form of DML-returning-rows", (code.match(/with (claimed|restarted) as \(/g) || []).length === 2);
  check("sql: restart is rate limited", /last_resend_at < now\(\) - make_interval/.test(code));
  check("sql: not applied by this change — no supabase client/exec in the code path", !/migrations/.test(read("src/lib/music/delivery/deps.ts")));

  const pay = read("src/lib/musicOrderPayment.ts");
  const verifyAt = pay.indexOf("fapshiTxMatchesMusicOrder(tx, order)");
  const hookAt = pay.indexOf("activateVerifiedDelivery(deliveryDeps");
  check("payment: delivery is activated only after the Fapshi amount/order binding check", verifyAt > 0 && hookAt > verifyAt && pay.indexOf('if (tx.status === "SUCCESSFUL") {') < hookAt);
  check("payment: the delivery hook sits inside the SUCCESSFUL branch, before its closing return", /activateVerifiedDelivery[\s\S]{0,400}\r?\n  }\r?\n\r?\n  return tx\.status;/.test(pay));
  check("payment: earnings/commission code is untouched", /music_sale_earnings/.test(pay) && /getEffectiveMusicCommissionRate/.test(pay) && /platformFee = Math\.round\(gross \* commissionRate \* 100\) \/ 100/.test(pay));

  const markPaid = read("src/app/api/music/orders/[id]/mark-paid/route.ts");
  check("mark-paid: an artist's manual 'paid' click never triggers delivery", !/delivery/i.test(markPaid));

  const tokenRoute = read("src/app/api/music/delivery/[token]/[trackId]/route.ts");
  check("download route: authorises through the token only", /authorizeDeliveryDownload\(/.test(tokenRoute) && !/orders\//.test(tokenRoute.replace(/\/\/.*$/gm, "")) && !/searchParams/.test(tokenRoute));
  check("download route: redirects to a 10-minute signed URL, never returns a public URL or the path", /createSignedUrl\(target\.path, 600/.test(tokenRoute) && !/getPublicUrl/.test(tokenRoute) && !/json\(\{[^}]*path/.test(tokenRoute));
  check("download route: every refusal is the same 404 with no-store", /status: 404/.test(tokenRoute) && /no-store/.test(tokenRoute));

  const resend = read("src/app/api/customer/music/resend/route.ts");
  check("resend route: same-origin, customer session, ownership check, before any send", /isSameOrigin\(request\)/.test(resend) && /getCustomerFromCookie\(\)/.test(resend) && resend.indexOf("resolveOwnedOrderIds") < resend.indexOf("requestResend(") && /owned\.includes\(orderId\)/.test(resend));
  check("resend route: takes no email address from the request and returns none", !/email/i.test(resend.replace(/\/\/.*$/gm, "")));
  check("resend route: a non-owned order is indistinguishable from a missing one (404)", /not_found"\s*},\s*404/.test(resend));

  const cron = read("src/app/api/cron/music-delivery-retry/route.ts");
  check("cron: protected by CRON_SECRET with a constant-time compare, fails closed", /if \(!secret\) return false/.test(cron) && /timingSafeEqual/.test(cron));
  check("cron: scheduled in vercel.json", /music-delivery-retry/.test(read("vercel.json")));

  const orders = read("src/app/api/music/orders/route.ts");
  const emailGate = orders.indexOf("email_required");
  check("checkout: email required for song/release, before ticket inventory is reserved", emailGate > 0 && emailGate < orders.indexOf("reserve_event_ticket_type") && /item_type === "song" \|\| l\?\.item_type === "release"/.test(orders));
  check("checkout: delivery registration can never fail the order", /try \{\s*await registerDeliveryAtCheckout[\s\S]*?\} catch/.test(orders));
  check("checkout: pricing/commission lines untouched", /price_snapshot: Number\(track\.price\)/.test(orders) && /Math\.max\(1, Math\.min\(20/.test(orders));

  const store = read("src/components/music/MusicStorePage.tsx");
  check("checkout UI: email only required when the cart has a song or release", /needsDeliveryEmail = cart\.some\(\(l\) => l\.itemType === "song" \|\| l\.itemType === "release"\)/.test(store) && /required=\{needsDeliveryEmail\}/.test(store));

  const provider = read("src/lib/email/provider.ts");
  check("provider: attachments and idempotencyKey are optional additions only", /attachments\?:/.test(provider) && /idempotencyKey\?:/.test(provider) && /input\.idempotencyKey \?\?/.test(provider) && /\.\.\.\(input\.attachments\?\.length/.test(provider));
  check("provider: no new email service — still Resend through sendEmail()", !/sendgrid|postmark|mailgun|nodemailer/i.test(read("src/lib/music/delivery/deps.ts")) && /sendEmail\(/.test(read("src/lib/music/delivery/deps.ts")));

  const deps = read("src/lib/music/delivery/deps.ts");
  check("storage: full file read from the private bucket server-side with no URL minted", /from\(BUCKET\)\.download\(path\)/.test(deps) && !/createSignedUrl|getPublicUrl/.test(deps));
  check("storage: only protected_audio_path is selected, never preview_audio_url or audio_url", /protected_audio_path/.test(deps) && !/preview_audio_url|audio_url/.test(deps.replace(/protected_audio_path/g, "")));

  // translations: every new key exists in both languages
  const en = read("src/lib/i18n/translations.en.ts"), fr = read("src/lib/i18n/translations.fr.ts");
  const keys = ["emailLabelRequired", "emailRequiredError", "emailDeliveryOnItsWayNote", "subject:", "heading:", "youPurchased:", "byArtist:", "attachedNote:", "attachedPluralNote:", "partialNote:", "linkOnlyNote:", "enjoyNote:", "downloadButton:", "downloadTrack:", "linkNote:", "thanks:", "emailMe:", "emailSent:", "emailQueued:", "emailCooldown:", "emailNoAddress:", "emailNotEligible:", "emailFailed:"];
  check("i18n: every new string exists in English and French", keys.every((k) => en.includes(k.replace(":", "")) && fr.includes(k.replace(":", ""))), keys.filter((k) => !(en.includes(k.replace(":", "")) && fr.includes(k.replace(":", "")))).join(","));
}

const failed = results.filter((x) => !x.pass);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
