// Music purchase -> MP3 email reliability (src/lib/music/delivery: classify, engine recovery, providerEvents, sweep, monitor, admin).
// A paid music purchase must never silently disappear from the delivery pipeline: failures are classified, retried with backoff or
// parked for a person, recovered after a crash, found when they were never registered, and visible to an administrator.
// No database, no network, no real email: the engine runs against an in-memory store that reproduces the migration's SQL semantics.
//   Run:  node scripts/tests/musicDeliveryReliability.test.mjs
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
const C = jiti(path.join(REPO, "src/lib/music/delivery/classify.ts"));
const PE = jiti(path.join(REPO, "src/lib/music/delivery/providerEvents.ts"));
const SW = jiti(path.join(REPO, "src/lib/music/delivery/sweep.ts"));

const MB = 1024 * 1024;
const SECRET = "test-secret-test-secret-1234567890";
const ORDER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORDER2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const T1 = "11111111-1111-4111-8111-111111111111";

function makeWorld() {
  const w = { clock: new Date("2026-12-15T12:00:00Z"), rows: new Map(), orders: new Map(), files: new Map(), sent: [], sendResult: () => ({ ok: true, providerMessageId: `msg_${w.sent.length}` }), fapshiPaid: new Map(), fapshiCalls: 0, nextId: 1, paidWithoutRow: [], orderWrites: 0 };
  const ms = () => w.clock.getTime();
  const store = {
    async getRow(o) { const r = w.rows.get(o); return r ? { ...r } : null; },
    async insertAwaiting(o, email, locale) {
      if (w.rows.has(o)) return;
      w.rows.set(o, { id: `row-${w.nextId++}`, order_id: o, recipient_email: email, locale, status: "awaiting_payment", attempts: 0, attempts_floor: 0, next_attempt_at: w.clock.toISOString(), claimed_at: null, token_version: 1, token_hash: null, token_expires_at: null, sent_at: null, last_error: null, provider_message_id: null });
    },
    async activate(o) { const r = w.rows.get(o); if (r && r.status === "awaiting_payment") { r.status = "pending"; r.next_attempt_at = new Date(ms() - 1000).toISOString(); } },
    async deferVerification(o, until) { const r = w.rows.get(o); if (r && r.status === "awaiting_payment") r.next_attempt_at = until; },
    async claim(o, lease) {
      const r = w.rows.get(o); if (!r) return null;
      const due = (r.status === "pending" || r.status === "failed") && new Date(r.next_attempt_at).getTime() <= ms();
      const stale = r.status === "sending" && new Date(r.claimed_at).getTime() < ms() - lease * 1000;
      if (!due && !stale) return null;
      r.status = "sending"; r.claimed_at = w.clock.toISOString(); r.attempts += 1; return { ...r };
    },
    async restart() { return null; },
    async setToken(id, hash, exp) { for (const r of w.rows.values()) if (r.id === id) { r.token_hash = hash; r.token_expires_at = exp; } },
    async complete(row, result) {
      const r = w.rows.get(row.order_id);
      if (!r || r.status !== "sending" || r.attempts !== row.attempts) return false;
      Object.assign(r, { status: "sent", sent_at: w.clock.toISOString(), attachment_mode: result.mode, provider_message_id: result.messageId, last_error: result.note ?? null, claimed_at: null });
      return true;
    },
    async release(row, result) {
      const r = w.rows.get(row.order_id);
      if (!r || r.status !== "sending" || r.attempts !== row.attempts) return;
      Object.assign(r, { status: result.status, attempts: result.refundAttempt ? Math.max(0, row.attempts - 1) : row.attempts, last_error: result.error, next_attempt_at: result.retryAt ?? w.clock.toISOString(), claimed_at: null });
    },
    async loadOrder(o) { const x = w.orders.get(o); return x ? { ...x, tracks: x.tracks.map((t) => ({ ...t })) } : null; },
    async findByTokenHash(h) { for (const r of w.rows.values()) if (r.token_hash === h) return { ...r }; return null; },
    async listDue(limit) {
      const out = [];
      for (const r of w.rows.values()) {
        const due = (r.status === "pending" || r.status === "failed") && new Date(r.next_attempt_at).getTime() <= ms();
        const stuck = r.status === "sending" && new Date(r.claimed_at).getTime() < ms() - 300_000;
        const unverified = r.status === "awaiting_payment" && w.orders.get(r.order_id)?.paymentStatus === "paid";
        if (due || stuck || unverified) out.push(r.order_id);
      }
      return out.slice(0, limit);
    },
    async listPaidWithoutRow(limit) { return [...w.orders.values()].filter((o) => o.paymentStatus === "paid" && o.hasMusicItems && !w.rows.has(o.id)).map((o) => o.id).slice(0, limit); },
    async adminRestart(o, newEmail) {
      const r = w.rows.get(o); if (!r || r.status === "sending") return null;
      if (newEmail) r.recipient_email = newEmail;
      if (r.status === "awaiting_payment" || r.status === "pending") return { ...r };
      Object.assign(r, { status: "pending", attempts_floor: r.attempts, next_attempt_at: new Date(ms() - 1000).toISOString(), claimed_at: null, token_version: r.token_version + 1, token_hash: null, token_expires_at: null, last_error: null });
      return { ...r };
    },
  };
  const deps = {
    store,
    now: () => new Date(w.clock),
    tokenSecret: () => SECRET,
    siteUrl: () => "https://example.test",
    async fileSize(p) { return w.files.get(p)?.size ?? null; },
    async fileExists(p) { return w.files.has(p); },
    async readFile(p) { const f = w.files.get(p); return f ? Buffer.alloc(Math.min(f.size, 64), 7) : null; },
    async send(input) { w.sent.push(input); return w.sendResult(input); },
    async verifyFapshiPaid(o) { w.fapshiCalls++; return !!w.fapshiPaid.get(o); },
  };
  w.deps = deps; w.store = store;
  w.addOrder = (id, over = {}) => {
    const tracks = over.tracks ?? [{ id: T1, title: "My Era", artistName: "Jay Kay", path: "u1/full-1.mp3", downloadEnabled: true }];
    for (const t of tracks) if (!w.files.has(t.path)) w.files.set(t.path, { size: 4 * MB });
    w.orders.set(id, { id, paymentStatus: "paid", customerEmail: "fan@example.com", artistName: "Jay Kay", replyTo: "jay@example.com", hasMusicItems: true, unavailableTracks: 0, ...over, tracks });
    w.fapshiPaid.set(id, true);
    return w.orders.get(id);
  };
  w.paid = async (id = ORDER, locale = "en") => { await E.registerDeliveryAtCheckout(deps, id, "fan@example.com", locale); await E.activateVerifiedDelivery(deps, id); };
  return w;
}
const advance = (w, minutes) => { w.clock = new Date(w.clock.getTime() + minutes * 60_000); };

// A tiny chainable stand-in for the supabase client, enough for the code paths that talk to tables directly.
function fakeAdmin(tables) {
  const from = (name) => {
    const rows = tables[name] || (tables[name] = []);
    let filters = []; let patch = null; let limitN = Infinity;
    const run = () => {
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (patch) { hit.forEach((r) => Object.assign(r, patch)); return hit.map((r) => ({ ...r })); }
      return hit.slice(0, limitN).map((r) => ({ ...r }));
    };
    const b = {
      select() { return b; },
      update(p) { patch = p; return b; },
      eq(k, v) { filters.push((r) => r[k] === v); return b; },
      neq(k, v) { filters.push((r) => r[k] !== v); return b; },
      in(k, v) { filters.push((r) => v.includes(r[k])); return b; },
      not() { return b; }, or() { return b; }, gte() { return b; }, lt() { return b; }, order() { return b; },
      limit(n) { limitN = n; return b; },
      maybeSingle() { return Promise.resolve({ data: run()[0] ?? null, error: null }); },
      then(res, rej) { return Promise.resolve({ data: run(), error: null }).then(res, rej); },
    };
    return b;
  };
  return { from };
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Failure classification
// ---------------------------------------------------------------------------------------------------------------
check("classify: 503 and a network error are temporary", C.classifyFailure({ error: "x", status: 503 }) === "temporary" && C.classifyFailure({ error: "fetch failed" }) === "temporary");
check("classify: 429 is a rate limit, handed back (not counted)", C.classifyFailure({ error: "slow down", status: 429 }) === "rate_limited" && C.isRefundable("rate_limited"));
check("classify: 401/403 and no provider are our own setup problem, handed back", C.classifyFailure({ status: 401 }) === "provider_config" && C.classifyFailure({ status: 403 }) === "provider_config" && C.classifyFailure({ error: "provider_not_configured" }) === "provider_config" && C.isRefundable("provider_config"));
check("classify: an invalid-recipient 422 is permanent_recipient", C.classifyFailure({ error: "Invalid `to` field. The email address needs to be valid.", status: 422 }) === "permanent_recipient" && C.isPermanent("permanent_recipient"));
check("classify: a suppressed address is permanent_recipient", C.classifyFailure({ error: "all_recipients_suppressed" }) === "permanent_recipient");
check("classify: any other 4xx is permanent_provider and never auto-retried", C.classifyFailure({ error: "attachment too large", status: 422 }) === "permanent_provider" && C.classifyFailure({ status: 413 }) === "permanent_provider" && C.isPermanent("permanent_provider"));
check("classify: 408 timeout is temporary, not permanent", C.classifyFailure({ status: 408 }) === "temporary");
check("classify: last_error prefix round-trips", C.kindOfError(C.withKind("permanent_recipient", "bounced")) === "permanent_recipient" && C.kindOfError("provider_error_503") === null);
check("backoff: exact schedule without jitter", JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => C.backoffMinutes(n))) === JSON.stringify([1, 5, 15, 60, 180, 360, 720, 1440, 1440]));
{
  const lo = C.backoffMinutes(4, () => 0), hi = C.backoffMinutes(4, () => 0.999999);
  check("backoff: jitter stays within +-20% and never below one minute", lo >= 48 && lo <= 49 && hi <= 72 && hi >= 71 && C.backoffMinutes(1, () => 0) >= 1, `${lo} ${hi}`);
}

// ---------------------------------------------------------------------------------------------------------------
// 2-3. Payment -> delivery, recorded
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld(); w.addOrder(ORDER);
  await w.paid(ORDER, "fr");
  check("verified payment makes the delivery deliverable and sends exactly one email", (await E.processDelivery(w.deps, ORDER)) === "sent" && w.sent.length === 1);
  const row = await w.store.getRow(ORDER);
  check("delivery is recorded sent with the provider message id", row.status === "sent" && row.provider_message_id === "msg_1" && row.sent_at !== null && row.last_error === null);
  check("French purchase gets a French email", w.sent[0].subject.startsWith("Votre achat musical est prêt"));
  check("the delivery module never wrote to the order (no payment, no order, no earnings)", w.orderWrites === 0);
}

// ---------------------------------------------------------------------------------------------------------------
// 4. Temporary failure: retried with backoff, same provider key, one eventual email
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld(); w.addOrder(ORDER); await w.paid();
  let fails = 2; w.sendResult = () => (fails-- > 0 ? { ok: false, error: "provider_error_503", status: 503 } : { ok: true, providerMessageId: "msg_ok" });
  check("503 #1: delivery fails but the paid order is kept", (await E.processDelivery(w.deps, ORDER)) === "failed");
  let row = await w.store.getRow(ORDER);
  check("503 #1: row is failed, tagged temporary, retry in ~1 minute", row.status === "failed" && row.last_error.startsWith("temporary:") && Math.round((new Date(row.next_attempt_at) - w.clock) / 60000) === 1);
  check("503 #1: an immediate poll does not hammer the provider", (await E.retryDelivery(w.deps, ORDER)) === "not_claimed" && w.sent.length === 1);
  advance(w, 2);
  await E.retryDelivery(w.deps, ORDER);
  row = await w.store.getRow(ORDER);
  check("503 #2: second failure backs off to ~5 minutes", row.status === "failed" && Math.round((new Date(row.next_attempt_at) - w.clock) / 60000) === 5);
  advance(w, 6);
  check("third attempt succeeds", (await E.retryDelivery(w.deps, ORDER)) === "sent");
  const keys = new Set(w.sent.map((s) => s.idempotencyKey));
  check("every attempt of the same send used the SAME provider idempotency key (provider-side dedupe)", keys.size === 1 && w.sent.length === 3);
  check("after success it is final: no further send", (await E.retryDelivery(w.deps, ORDER)) === "done" && w.sent.length === 3);
}

// jitter wiring: with deps.random the wait is spread, without it exact
{
  const w = makeWorld(); w.addOrder(ORDER); await w.paid(); w.deps.random = () => 1 - 1e-9;
  w.sendResult = () => ({ ok: false, error: "x", status: 500 });
  await E.processDelivery(w.deps, ORDER);
  const row = await w.store.getRow(ORDER);
  check("jitter is applied when a random source is wired", Math.abs((new Date(row.next_attempt_at) - w.clock) / 60000 - 1.2) < 0.02, String((new Date(row.next_attempt_at) - w.clock) / 60000));
}

// ---------------------------------------------------------------------------------------------------------------
// 5. Permanent rejections and invalid addresses
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld(); w.addOrder(ORDER); await w.paid();
  w.sendResult = () => ({ ok: false, error: "Invalid `to` field. The email address needs to be valid.", status: 422 });
  check("invalid recipient: stops at once, no retries", (await E.processDelivery(w.deps, ORDER)) === "abandoned");
  const row = await w.store.getRow(ORDER);
  check("invalid recipient: row needs attention with a clear reason and the paid order is untouched", row.status === "abandoned" && row.last_error.startsWith("permanent_recipient:") && w.orders.get(ORDER).paymentStatus === "paid");
  advance(w, 100000);
  check("invalid recipient: the sweep never retries it", (await E.retryDelivery(w.deps, ORDER)) === "done" && w.sent.length === 1);
  check("invalid recipient: it is not listed as due work", !(await w.store.listDue(10)).includes(ORDER));

  const bad = await E.adminRetryDelivery(w.deps, ORDER, { newEmail: "not-an-address" });
  check("admin: an invalid corrected address is rejected before anything is touched", bad.result === "invalid_email" && w.sent.length === 1 && (await w.store.getRow(ORDER)).status === "abandoned");
  w.sendResult = () => ({ ok: true, providerMessageId: "msg_fixed" });
  const fixed = await E.adminRetryDelivery(w.deps, ORDER, { newEmail: "  Fixed@Example.com " });
  const after = await w.store.getRow(ORDER);
  check("admin: corrected address is normalised, delivery re-sent to it, row becomes sent", fixed.result === "sent" && w.sent.at(-1).to === "fixed@example.com" && after.status === "sent" && after.recipient_email === "fixed@example.com");
  check("admin: the restart used a new link version and a new provider key (the old key would be answered with the original)", after.token_version === 2 && w.sent.at(-1).idempotencyKey !== w.sent[0].idempotencyKey);
  check("admin: a delivery that already went out needs explicit confirmation to email again", (await E.adminRetryDelivery(w.deps, ORDER)).result === "needs_confirmation" && w.sent.length === 2);
  check("admin: confirmed resend sends again", (await E.adminRetryDelivery(w.deps, ORDER, { confirmResend: true })).result === "sent" && w.sent.length === 3);

  const w2 = makeWorld(); w2.addOrder(ORDER); w2.orders.get(ORDER).paymentStatus = "unpaid"; await E.registerDeliveryAtCheckout(w2.deps, ORDER, "fan@example.com", "en");
  check("admin: cannot push an unpaid order", (await E.adminRetryDelivery(w2.deps, ORDER)).result === "not_eligible" && w2.sent.length === 0);
  const w3 = makeWorld(); w3.addOrder(ORDER); await w3.paid(); await E.processDelivery(w3.deps, ORDER);
  w3.orders.get(ORDER).paymentStatus = "refunded";
  check("admin: cannot re-send an order that is no longer paid", (await E.adminRetryDelivery(w3.deps, ORDER, { confirmResend: true })).result === "not_eligible");
}

// rate limit / our own setup never use up the delivery's attempts
{
  const w = makeWorld(); w.addOrder(ORDER); await w.paid();
  w.sendResult = () => ({ ok: false, error: "Too many requests", status: 429 });
  await E.processDelivery(w.deps, ORDER);
  let row = await w.store.getRow(ORDER);
  check("429: failed, attempt handed back, retried in 30 minutes", row.status === "failed" && row.attempts === 0 && Math.round((new Date(row.next_attempt_at) - w.clock) / 60000) === 30);
  const w2 = makeWorld(); w2.addOrder(ORDER); await w2.paid();
  w2.sendResult = () => ({ ok: false, error: "API key is invalid", status: 401 });
  for (let i = 0; i < 12; i++) { await E.processDelivery(w2.deps, ORDER); advance(w2, 61); }
  row = await w2.store.getRow(ORDER);
  check("401 (broken email setup) 12 times over: still failed and recoverable, never abandoned", row.status === "failed" && row.last_error.startsWith("provider_config:"));
  w2.sendResult = () => ({ ok: true, providerMessageId: "msg_after_fix" });
  check("once the setup is fixed the same delivery goes out", (await E.retryDelivery(w2.deps, ORDER)) === "sent");
}

// ---------------------------------------------------------------------------------------------------------------
// 6-7. Duplicates and concurrency
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld(); w.addOrder(ORDER);
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "fan@example.com", "en");
  await E.registerDeliveryAtCheckout(w.deps, ORDER, "fan@example.com", "en");
  check("duplicate checkout registration keeps one row", w.rows.size === 1);
  // the same payment confirmation delivered by 6 callbacks at once, each also trying to send
  await Promise.all(Array.from({ length: 6 }, async () => { if ((await E.activateVerifiedDelivery(w.deps, ORDER)) === "activated") await E.processDelivery(w.deps, ORDER); }));
  check("6 duplicate payment callbacks send exactly one email", w.sent.length === 1 && (await w.store.getRow(ORDER)).status === "sent");
  await Promise.all(Array.from({ length: 5 }, () => E.retryDelivery(w.deps, ORDER)));
  check("5 concurrent retry workers after success send nothing more", w.sent.length === 1);
}
{
  const w = makeWorld(); w.addOrder(ORDER); await w.paid();
  const gate = {}; gate.p = new Promise((r) => (gate.release = r));
  w.deps.send = async (input) => { w.sent.push(input); await gate.p; return { ok: true, providerMessageId: "msg_slow" }; };
  const workers = Array.from({ length: 5 }, () => E.processDelivery(w.deps, ORDER));
  await new Promise((r) => setTimeout(r, 20)); gate.release();
  const outcomes = await Promise.all(workers);
  check("5 workers racing one claim: exactly one sends, the rest are turned away", w.sent.length === 1 && outcomes.filter((o) => o === "sent").length === 1 && outcomes.filter((o) => o === "not_claimed").length === 4, JSON.stringify(outcomes));
}

// ---------------------------------------------------------------------------------------------------------------
// 8. Interruption (crash after the claim / after the provider accepted)
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld(); w.addOrder(ORDER); await w.paid();
  const claimed = await w.store.claim(ORDER, 300); // a worker takes the row and then dies
  check("crash: the row is left 'sending' (visible, not lost)", claimed.status === "sending" && (await w.store.getRow(ORDER)).status === "sending");
  check("crash: while the lease is live nobody double-sends", (await E.processDelivery(w.deps, ORDER)) === "not_claimed" && w.sent.length === 0);
  check("crash: the daily sweep does not list it yet", !(await w.store.listDue(10)).includes(ORDER));
  advance(w, 6);
  check("crash: after the lease expires it is listed as stuck work", (await w.store.listDue(10)).includes(ORDER));
  check("crash: a later poll recovers and sends it", (await E.retryDelivery(w.deps, ORDER)) === "sent" && w.sent.length === 1);
  check("crash: the recovered email carries the same provider key a half-finished first send would have used", w.sent[0].idempotencyKey === `music-delivery-${(await w.store.getRow(ORDER)).id}-v1`);
}
{
  // provider accepted but the worker died before recording it, then the provider key makes the replay harmless
  const w = makeWorld(); w.addOrder(ORDER); await w.paid();
  const seen = new Map();
  w.deps.send = async (input) => { w.sent.push(input); if (!seen.has(input.idempotencyKey)) seen.set(input.idempotencyKey, "msg_original"); return { ok: true, providerMessageId: seen.get(input.idempotencyKey) }; };
  const row1 = await w.store.claim(ORDER, 300);
  await w.deps.send({ idempotencyKey: `music-delivery-${row1.id}-v1`, to: "x" }); // accepted by the provider, then the process died
  advance(w, 6);
  await E.retryDelivery(w.deps, ORDER);
  const row = await w.store.getRow(ORDER);
  check("accepted-but-unrecorded: replay reuses the key, so the provider returns the original message and we record it once", row.status === "sent" && row.provider_message_id === "msg_original" && new Set(w.sent.map((s) => s.idempotencyKey)).size === 1);
}
{
  // a worker whose lease expired must not overwrite its replacement's result
  const w = makeWorld(); w.addOrder(ORDER); await w.paid();
  const stale = await w.store.claim(ORDER, 300);
  advance(w, 6);
  const fresh = await w.store.claim(ORDER, 300);
  const okStale = await w.store.complete(stale, { mode: "attached", messageId: "stale" });
  const okFresh = await w.store.complete(fresh, { mode: "attached", messageId: "fresh" });
  check("fencing: the replaced worker cannot record its outcome, the new owner can", okStale === false && okFresh === true && (await w.store.getRow(ORDER)).provider_message_id === "fresh");
}

// ---------------------------------------------------------------------------------------------------------------
// 9. Provider timeout and thrown errors never lose the paid order
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld(); w.addOrder(ORDER); await w.paid();
  w.deps.send = async () => { throw new Error("The operation was aborted due to timeout"); };
  check("send throws (timeout): delivery fails, no crash", (await E.processDelivery(w.deps, ORDER)) === "failed");
  const row = await w.store.getRow(ORDER);
  check("send throws: the row is failed + temporary and the order is still paid", row.status === "failed" && row.last_error.startsWith("temporary: exception:") && w.orders.get(ORDER).paymentStatus === "paid");
  w.deps.send = async (i) => { w.sent.push(i); return { ok: true, providerMessageId: "m" }; };
  advance(w, 2);
  check("send throws: the next attempt delivers it", (await E.retryDelivery(w.deps, ORDER)) === "sent");
  const w2 = makeWorld(); w2.addOrder(ORDER); await w2.paid();
  w2.deps.readFile = async () => { throw new Error("storage 500"); };
  const o = await E.processDelivery(w2.deps, ORDER);
  check("storage read failure degrades to a link-only email, still delivered", o === "sent" && w2.sent[0].attachments.length === 0 && (await w2.store.getRow(ORDER)).attachment_mode === "link_only");
}

// attempt budget: a temporary failure that never clears ends in a visible 'needs attention', not a silent loop
{
  const w = makeWorld(); w.addOrder(ORDER); await w.paid();
  w.sendResult = () => ({ ok: false, error: "provider_error_500", status: 500 });
  for (let i = 0; i < E.DELIVERY_MAX_ATTEMPTS + 2; i++) { await E.retryDelivery(w.deps, ORDER); advance(w, 1500); }
  const row = await w.store.getRow(ORDER);
  check("8 temporary failures in a row end as abandoned (needs attention), kept and visible", row.status === "abandoned" && row.attempts === E.DELIVERY_MAX_ATTEMPTS && row.last_error.startsWith("temporary:"), JSON.stringify(row));
  check("abandoned work is not retried forever", w.sent.length === E.DELIVERY_MAX_ATTEMPTS);
}

// ---------------------------------------------------------------------------------------------------------------
// 10. Missing MP3
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld(); w.addOrder(ORDER, { tracks: [], unavailableTracks: 1 }); await w.paid();
  check("missing file: never silently skipped", (await E.processDelivery(w.deps, ORDER)) === "failed" && (await w.store.getRow(ORDER)).status === "failed");
  let row = await w.store.getRow(ORDER);
  check("missing file: reported as missing_audio and retried in hours", row.last_error.startsWith("missing_audio:") && Math.round((new Date(row.next_attempt_at) - w.clock) / 3600000) === 6);
  check("missing file: nothing was emailed", w.sent.length === 0);
  // the artist uploads it
  w.orders.get(ORDER).tracks = [{ id: T1, title: "My Era", artistName: "Jay Kay", path: "u1/full-1.mp3", downloadEnabled: true }]; w.orders.get(ORDER).unavailableTracks = 0; w.files.set("u1/full-1.mp3", { size: 4 * MB });
  advance(w, 361);
  check("missing file: delivers once the file exists", (await E.retryDelivery(w.deps, ORDER)) === "sent" && w.sent.length === 1);
}
{
  const w = makeWorld(); w.addOrder(ORDER); await w.paid(); w.files.delete("u1/full-1.mp3");
  check("file gone from storage: reported, not mailed as a dead link", (await E.processDelivery(w.deps, ORDER)) === "failed" && w.sent.length === 0 && (await w.store.getRow(ORDER)).last_error.startsWith("missing_audio:"));
}
{
  const T2 = "22222222-2222-4222-8222-222222222222";
  const w = makeWorld();
  w.addOrder(ORDER, { tracks: [{ id: T1, title: "A", artistName: "Jay Kay", path: "u1/a.mp3", downloadEnabled: true }, { id: T2, title: "B", artistName: "Jay Kay", path: "u1/b.mp3", downloadEnabled: true }] });
  await w.paid(); w.files.delete("u1/b.mp3");
  check("release with one file gone: the available file is delivered", (await E.processDelivery(w.deps, ORDER)) === "sent" && w.sent[0].attachments.length === 1);
  check("release with one file gone: the gap is recorded for a person (sent, with a warning)", (await w.store.getRow(ORDER)).last_error.startsWith("partial_missing_audio:"));
}
{
  const w = makeWorld(); w.addOrder(ORDER, { tracks: [{ id: T1, title: "My Era", artistName: "Jay Kay", path: "u1/full-1.mp3", downloadEnabled: false }] }); await w.paid();
  check("artist turned downloads off: a deliberate skip, not a failure", (await E.processDelivery(w.deps, ORDER)) === "skipped" && w.sent.length === 0);
}

// ---------------------------------------------------------------------------------------------------------------
// 11-13. Detection and reconciliation
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld(); w.addOrder(ORDER); w.addOrder(ORDER2, { customerEmail: "other@example.com" });
  check("a paid order with no delivery row is detected", JSON.stringify(await w.store.listPaidWithoutRow(10)) === JSON.stringify([ORDER, ORDER2]));
  const counts = await E.recoverPaidWithoutDelivery(w.deps, 10);
  check("reconcile: both are re-verified with Fapshi, registered, activated and delivered", w.fapshiCalls === 2 && w.sent.length === 2 && counts.recovered_sent === 2, JSON.stringify(counts));
  check("reconcile: it goes to each order's own checkout address", JSON.stringify(w.sent.map((s) => s.to).sort()) === JSON.stringify(["fan@example.com", "other@example.com"]));
  check("reconcile: a second run finds nothing and sends nothing", (await E.recoverPaidWithoutDelivery(w.deps, 10)).recovered_sent === undefined && w.sent.length === 2);
}
{
  const w = makeWorld(); w.addOrder(ORDER); w.fapshiPaid.set(ORDER, false); // the artist hand-marked it paid; Fapshi never saw it
  const counts = await E.recoverPaidWithoutDelivery(w.deps, 10);
  check("reconcile: an order Fapshi does not confirm is NEVER delivered", w.sent.length === 0 && counts.recovered_not_eligible === 1);
  const row = await w.store.getRow(ORDER);
  check("reconcile: it is parked 'awaiting_payment' with a 24h re-check so it is not asked every run", row.status === "awaiting_payment" && new Date(row.next_attempt_at) - w.clock >= 23 * 3600000);
  const calls = w.fapshiCalls; await E.retryDelivery(w.deps, ORDER);
  check("reconcile: the parked order does not trigger another Fapshi lookup before the re-check time", w.fapshiCalls === calls);
}
{
  const w = makeWorld(); w.addOrder(ORDER, { customerEmail: null });
  const counts = await E.recoverPaidWithoutDelivery(w.deps, 10);
  check("reconcile: a paid order with no usable address is reported (no_email), not guessed at", counts.recovered_no_email === 1 && w.sent.length === 0);
}
{
  const w = makeWorld(); w.addOrder(ORDER); w.addOrder(ORDER2); await w.paid(ORDER); await w.paid(ORDER2);
  await w.store.claim(ORDER, 300); // stuck
  w.sendResult = () => ({ ok: false, error: "x", status: 502 });
  await E.processDelivery(w.deps, ORDER2); // failed
  advance(w, 10);
  w.sendResult = () => ({ ok: true, providerMessageId: "m" });
  const counts = await SW.retryDueDeliveries(w.deps, 10, 10_000);
  check("sweep: stuck-processing and failed deliveries are both picked up and completed", counts.sent === 2 && (await w.store.getRow(ORDER)).status === "sent" && (await w.store.getRow(ORDER2)).status === "sent", JSON.stringify(counts));
}
{
  // a paid order whose activation never happened (crash between 'paid' and 'activate')
  const w = makeWorld(); w.addOrder(ORDER); await E.registerDeliveryAtCheckout(w.deps, ORDER, "fan@example.com", "en");
  const counts = await SW.retryDueDeliveries(w.deps, 10, 10_000);
  check("sweep: paid order whose activation never ran is verified with Fapshi and delivered", counts.sent === 1 && w.fapshiCalls === 1 && w.sent.length === 1, JSON.stringify(counts));
}

// payments that succeeded at Fapshi while nobody was polling
{
  const orders = [
    { id: "o1", payment_method: "mobile_money", music_order_items: [{ item_type: "song" }] },
    { id: "o2", payment_method: "mobile_money", music_order_items: [{ item_type: "ticket" }] },
    { id: "o3", payment_method: "mobile_money", music_order_items: [{ item_type: "release" }] },
    { id: "o4", payment_method: "mobile_money", music_order_items: [{ item_type: "merch" }, { item_type: "song" }] },
  ];
  const admin = fakeAdmin({ music_orders: orders });
  const asked = [];
  const counts = await SW.confirmPendingPayments(admin, 10, 10_000, async (_a, o) => { asked.push(o.id); return o.id === "o1" ? "SUCCESSFUL" : o.id === "o3" ? "CREATED" : "FAILED"; }, () => 0);
  check("payment sweep: only song/release orders are re-checked", JSON.stringify(asked) === JSON.stringify(["o1", "o3", "o4"]));
  check("payment sweep: outcomes are counted", counts.payment_successful === 1 && counts.payment_created === 1 && counts.payment_failed === 1, JSON.stringify(counts));
  const limited = []; await SW.confirmPendingPayments(admin, 2, 10_000, async (_a, o) => { limited.push(o.id); return "CREATED"; }, () => 0);
  check("payment sweep: bounded per run", limited.length === 2);
  const left = await SW.confirmPendingPayments(admin, 2, 10_000, async () => "CREATED");
  check("payment sweep: orders not reached this run are reported, not dropped", left.payment_unchecked === 1, JSON.stringify(left));
  // fairness: orders Fapshi keeps answering 'not paid' must not starve a paid one further down the list
  const seenAcross = new Set();
  for (const r of [0, 0.34, 0.67]) await SW.confirmPendingPayments(admin, 1, 10_000, async (_a, o) => { seenAcross.add(o.id); return "CREATED"; }, () => r);
  check("payment sweep: the start point rotates so every eligible order is reached over a few runs", seenAcross.size === 3, [...seenAcross].join());
  const boom = await SW.confirmPendingPayments(admin, 10, 10_000, async () => { throw new Error("fapshi down"); });
  check("payment sweep: a Fapshi outage on one order is counted and does not stop the run", boom.payment_error === 3);
}

// ---------------------------------------------------------------------------------------------------------------
// 14. "Accepted by the provider" is not "received": provider events
// ---------------------------------------------------------------------------------------------------------------
{
  const w = makeWorld(); w.addOrder(ORDER); await w.paid(); await E.processDelivery(w.deps, ORDER);
  const row = await w.store.getRow(ORDER);
  check("accepted: the row says 'sent' only; nothing in it claims recipient delivery", row.status === "sent" && !("delivered_at" in row) && !JSON.stringify(row).includes("delivered"));
  check("event: 'delivered' changes nothing on the delivery", PE.decideProviderEvent({ status: "sent", token_version: 1 }, { type: "email.delivered" }).action === "none");
  check("event: unrelated events are ignored", PE.decideProviderEvent({ status: "sent", token_version: 1 }, { type: "email.opened" }).action === "none");
  check("event: a delivery that is not 'sent' is never touched", PE.decideProviderEvent({ status: "pending", token_version: 1 }, { type: "email.bounced", bounceType: "Permanent" }).action === "none");
  check("event: a permanent bounce goes to a person, no auto-retry to a dead address", PE.decideProviderEvent({ status: "sent", token_version: 1 }, { type: "email.bounced", bounceType: "Permanent", reason: "mailbox does not exist" }).action === "manual");
  check("event: a spam complaint goes to a person", PE.decideProviderEvent({ status: "sent", token_version: 1 }, { type: "email.complained" }).action === "manual");
  const temp = PE.decideProviderEvent({ status: "sent", token_version: 1 }, { type: "email.bounced", bounceType: "Transient", reason: "mailbox full" });
  check("event: a transient bounce re-opens the delivery for another send", temp.action === "reopen" && temp.waitMinutes === 15);
  check("event: a provider-side failure re-opens it too", PE.decideProviderEvent({ status: "sent", token_version: 2 }, { type: "email.failed", reason: "x" }).action === "reopen");
  check("event: a mailbox that keeps bouncing is capped and handed to a person", PE.decideProviderEvent({ status: "sent", token_version: PE.MAX_AUTOMATIC_TOKEN_VERSION }, { type: "email.bounced", bounceType: "Transient" }).action === "manual");
}
{
  const rows = [{ id: "r1", status: "sent", attempts: 1, token_version: 1, provider_message_id: "msg_a", last_error: null }, { id: "r2", status: "sent", attempts: 1, token_version: 1, provider_message_id: "msg_b", last_error: null }];
  const admin = fakeAdmin({ music_delivery_emails: rows });
  check("apply: an unknown message id is ignored", (await PE.applyProviderEventToMusicDelivery(admin, "msg_zzz", { type: "email.bounced", bounceType: "Permanent" })) === "none");
  check("apply: no message id is ignored", (await PE.applyProviderEventToMusicDelivery(admin, undefined, { type: "email.bounced" })) === "none");
  check("apply: a permanent bounce parks exactly that delivery as needs-attention", (await PE.applyProviderEventToMusicDelivery(admin, "msg_a", { type: "email.bounced", bounceType: "Permanent", reason: "no such user" })) === "manual" && rows[0].status === "abandoned" && rows[0].last_error.startsWith("permanent_recipient: bounced") && rows[1].status === "sent");
  check("apply: a repeated event for the same message does nothing the second time", (await PE.applyProviderEventToMusicDelivery(admin, "msg_a", { type: "email.bounced", bounceType: "Permanent" })) === "none");
  check("apply: a transient bounce re-opens with a new link version and a delay", (await PE.applyProviderEventToMusicDelivery(admin, "msg_b", { type: "email.bounced", bounceType: "Transient", reason: "full" })) === "reopened" && rows[1].status === "pending" && rows[1].token_version === 2 && rows[1].token_hash === null && rows[1].attempts_floor === 1 && new Date(rows[1].next_attempt_at) > new Date());
}

// ---------------------------------------------------------------------------------------------------------------
// 15. Retrying never creates a payment, order, earning or a second charge (structure of the code, not just behaviour)
// ---------------------------------------------------------------------------------------------------------------
{
  const dir = "src/lib/music/delivery";
  const files = ["engine.ts", "classify.ts", "providerEvents.ts", "monitor.ts", "hooks.ts", "plan.ts", "template.ts", "token.ts", "email.ts"].map((f) => [f, read(`${dir}/${f}`)]);
  const deps = read(`${dir}/deps.ts`);
  check("no delivery module writes music_orders, earnings, payouts or items", [...files, ["deps.ts", deps], ["sweep.ts", read(`${dir}/sweep.ts`)]].every(([, src]) => !/from\(["'](music_orders|music_sale_earnings|music_order_items|music_payouts)["']\)\s*\.(insert|update|upsert|delete)/.test(src.replace(/\s+/g, " "))));
  check("engine has no Fapshi charge call (it can only ask whether THIS transaction succeeded)", !/fapshiDirectPay|fapshiInitiate|payment_method.*update|initiatePay/i.test(read(`${dir}/engine.ts`)));
  const sweep = read(`${dir}/sweep.ts`);
  check("the payment sweep settles through the existing checkAndConfirmFapshiOrder, never marks an order paid itself", /checkAndConfirmFapshiOrder/.test(sweep) && !/payment_status:\s*["']paid["']/.test(sweep));
  check("the payment sweep only looks at server-recorded Mobile Money transactions", /payment_method["'],\s*["']mobile_money/.test(sweep) && /pending_fapshi_trans_id["'],\s*["']is["'],\s*null/.test(sweep));
  const pay = read("src/lib/musicOrderPayment.ts");
  check("order confirmation still requires Fapshi to confirm this order's own transaction and amount", /fapshiGetStatus/.test(pay) && /fapshiTxMatchesMusicOrder/.test(pay) && pay.indexOf("fapshiTxMatchesMusicOrder") < pay.indexOf("music_sale_earnings"));
  check("delivery is still only reachable after that check", pay.indexOf("activateVerifiedDelivery") > pay.indexOf("fapshiTxMatchesMusicOrder"));
}

// ---------------------------------------------------------------------------------------------------------------
// 16. Data protection
// ---------------------------------------------------------------------------------------------------------------
{
  const api = read("src/app/api/admin/music/deliveries/route.ts");
  const retry = read("src/app/api/admin/music/deliveries/[orderId]/retry/route.ts");
  check("monitor API is admin-only (assertAdmin before any data is read)", api.includes("assertAdmin") && api.indexOf("assertAdmin()") < api.indexOf("getDeliveryMonitor()") && /Forbidden/.test(api) && /no-store/.test(api));
  check("retry API is admin-only and validates the order id", retry.includes("assertAdmin") && retry.indexOf("assertAdmin()") < retry.indexOf("adminRetryDelivery(") && /looksLikeUuid/.test(retry));
  check("retry API never echoes or audits the corrected address", !/details:[^}]*email\b/.test(retry.replace(/addressChanged[^}]*/, "")) && !/NextResponse\.json\([^)]*newEmail/.test(retry));
  check("retry API writes an audit entry", /admin_audit_log/.test(retry));
  const importers = [];
  const walk = (d) => { for (const f of fs.readdirSync(path.join(REPO, d), { withFileTypes: true })) { const p = `${d}/${f.name}`; if (f.isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(f.name) && /delivery\/monitor|getDeliveryMonitor/.test(read(p))) importers.push(p.replace(/\\/g, "/")); } };
  walk("src");
  check("the monitor (which carries buyers' addresses) is only used by admin code", importers.every((p) => /^src\/(app\/admin|app\/api\/admin|components\/admin|lib\/music\/delivery)\//.test(p)), importers.join(", "));
  const page = read("src/app/admin/music-deliveries/page.tsx");
  check("admin page lives under /admin (the layout enforces the admin role)", fs.existsSync(path.join(REPO, "src/app/admin/layout.tsx")) && /role !== "admin"/.test(read("src/app/admin/layout.tsx")) && /force-dynamic/.test(page));
  const hook = read("src/app/api/email/webhook/route.ts");
  check("the Resend webhook still verifies the signature before touching the body", hook.indexOf("verify(payload, headers)") > 0 && hook.indexOf("verify(payload, headers)") < hook.indexOf("applyProviderEventToMusicDelivery("));
  const cron = read("src/app/api/cron/music-delivery-retry/route.ts");
  check("the cron route still rejects without CRON_SECRET and returns counts only", /CRON_SECRET/.test(cron) && /timingSafeEqual/.test(cron) && !/recipient|email/i.test(cron.replace(/delivery emails|Safety-net[^\n]*|music delivery emails/gi, "")));
  const mig = read("supabase/migrations/2026-12-12_music_delivery_emails.sql");
  check("the delivery table is still service-role only (RLS on, no policy, anon/authenticated revoked)", /enable row level security/.test(mig) && !/create policy/i.test(mig) && /revoke all on table music_delivery_emails from public, anon, authenticated, service_role/.test(mig));
  check("no new migration is needed by this change", !fs.readdirSync(path.join(REPO, "supabase/migrations")).some((f) => /music.*(deliver|reliab)/i.test(f) && !/2026-12-12_music_delivery_emails/.test(f)));
  check("artist-facing routes never import the monitor or the admin retry", ["src/app/api/music", "src/app/dashboard/music", "src/components/music"].every((d) => { const hits = []; const w2 = (x) => { for (const f of fs.readdirSync(path.join(REPO, x), { withFileTypes: true })) { const p = `${x}/${f.name}`; if (f.isDirectory()) w2(p); else if (/\.(ts|tsx)$/.test(f.name) && /adminRetryDelivery|getDeliveryMonitor/.test(read(p))) hits.push(p); } }; w2(d); return hits.length === 0; }));
  check("the order polls do not expose delivery state or addresses to the fan", !/music_delivery_emails|recipient_email/.test(read("src/app/api/music/orders/[id]/pay-status/route.ts")));
}

// ---------------------------------------------------------------------------------------------------------------
// English + French
// ---------------------------------------------------------------------------------------------------------------
{
  const shape = (o, p = "") => Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? shape(v, `${p}${k}.`) : [`${p}${k}`])).sort();
  const en = read("src/lib/i18n/translations.en.ts"), fr = read("src/lib/i18n/translations.fr.ts");
  const grab = (src) => { const i = src.indexOf("adminMusicDeliveries: {"); let depth = 0, j = src.indexOf("{", i); const s = j; for (; j < src.length; j++) { if (src[j] === "{") depth++; else if (src[j] === "}" && --depth === 0) break; } return Function(`return (${src.slice(s, j + 1)})`)(); };
  const a = grab(en), b = grab(fr);
  check("admin monitor strings exist in English and French with identical keys", JSON.stringify(shape(a)) === JSON.stringify(shape(b)) && shape(a).length > 40);
  check("no French monitor string is left in English", ["title", "subtitle", "empty", "retry", "providerNote"].every((k) => a[k] !== b[k]));
  const labelsOk = Object.keys(a.status).every((k) => b.status[k]) && Object.keys(a.kind).every((k) => b.kind[k]) && Object.keys(a.result).every((k) => b.result[k]);
  check("every status, failure kind and result has both languages", labelsOk);
  check("every failure kind the engine can store has a label", C.FAILURE_KINDS.every((k) => a.kind[k] && b.kind[k]));
  for (const loc of ["en", "fr"]) {
    const w = makeWorld(); w.addOrder(ORDER); await w.paid(ORDER, loc);
    w.sendResult = () => ({ ok: false, error: "x", status: 500 }); await E.processDelivery(w.deps, ORDER);
    w.sendResult = () => ({ ok: true, providerMessageId: "m" }); advance(w, 2); await E.retryDelivery(w.deps, ORDER);
    const mail = w.sent.at(-1);
    check(`${loc}: a retried delivery is still sent in the fan's language, once, to the right person`, (await w.store.getRow(ORDER)).status === "sent" && mail.to === "fan@example.com" && (loc === "fr" ? /Votre achat musical/.test(mail.subject) : /Your music purchase/.test(mail.subject)));
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Real sendEmail + deps.send: provider status reaches the engine; a broken certificate never blocks the MP3
// ---------------------------------------------------------------------------------------------------------------
{
  process.env.RESEND_API_KEY = "re_test"; process.env.RESEND_FROM_EMAIL = "Ringo <no-reply@example.test>";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:9"; process.env.SUPABASE_SERVICE_ROLE_KEY = "x".repeat(40); process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "y".repeat(40);
  const realFetch = globalThis.fetch;
  const seenHeaders = [];
  let script = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.resend.com")) {
      seenHeaders.push(init.headers);
      const step = script.shift() ?? { status: 200, body: { id: "re_msg" } };
      if (step.throw) throw new Error(step.throw);
      return new Response(JSON.stringify(step.body), { status: step.status, headers: { "content-type": "application/json" } });
    }
    throw new Error("network blocked in test"); // supabase etc.
  };
  const realTimeout = globalThis.setTimeout; globalThis.setTimeout = (fn, ms, ...a) => realTimeout(fn, Math.min(ms, 1), ...a); // skip the provider's own 0.3-0.9s waits
  try {
    const P = jiti(path.join(REPO, "src/lib/email/provider.ts"));
    const D = jiti(path.join(REPO, "src/lib/music/delivery/deps.ts"));
    const mail = { to: "fan@example.com", subject: "s", html: "<p>x</p>", replyTo: null, attachments: [{ filename: "a.mp3", content: Buffer.from("abc") }], idempotencyKey: "k-1", orderId: ORDER };

    script = [{ status: 422, body: { message: "Invalid `to` field. The email address needs to be valid." } }];
    let r = await P.sendEmail({ to: "fan@example.com", subject: "s", html: "x" });
    check("provider: a 422 reports its HTTP status and is not retried inside the request", r.ok === false && r.status === 422 && seenHeaders.length === 1 && C.classifyFailure(r) === "permanent_recipient");
    seenHeaders.length = 0; script = [{ status: 503, body: { message: "unavailable" } }, { status: 503, body: { message: "unavailable" } }, { status: 503, body: { message: "unavailable" } }];
    r = await P.sendEmail({ to: "fan@example.com", subject: "s", html: "x" });
    check("provider: a 503 is retried inside the request then reported with status 503", r.ok === false && r.status === 503 && seenHeaders.length === 3 && C.classifyFailure(r) === "temporary");
    seenHeaders.length = 0; script = [{ status: 429, body: { message: "rate" } }, { status: 200, body: { id: "re_after_429" } }];
    r = await P.sendEmail({ to: "fan@example.com", subject: "s", html: "x" });
    check("provider: a 429 then success is retried in-request and returns the message id", r.ok === true && r.providerMessageId === "re_after_429");
    seenHeaders.length = 0; script = [{ throw: "fetch failed" }, { throw: "fetch failed" }, { throw: "fetch failed" }];
    r = await P.sendEmail({ to: "fan@example.com", subject: "s", html: "x" });
    check("provider: a network failure has no status and classifies as temporary", r.ok === false && r.status === undefined && C.classifyFailure(r) === "temporary");

    // deps.send with a certificate module that explodes: the MP3 email must still go out
    seenHeaders.length = 0; script = [];
    const exploding = { from() { throw new Error("certificate lookup exploded"); }, storage: { from() { throw new Error("storage exploded"); } } };
    const deps = D.buildDeliveryDeps(exploding);
    const realErr = console.error; console.error = () => {};
    r = await deps.send(mail);
    console.error = realErr;
    check("certificate failure never blocks the MP3 email (it is sent, with the MP3, under the delivery's idempotency key)", r.ok === true && seenHeaders.length === 1 && seenHeaders[0]["Idempotency-Key"] === "k-1");
    check("the production deps wire a jitter source and a storage existence check", typeof deps.random === "function" && typeof deps.fileExists === "function" && typeof deps.store.listPaidWithoutRow === "function" && typeof deps.store.adminRestart === "function");
  } finally {
    globalThis.fetch = realFetch; globalThis.setTimeout = realTimeout;
  }
}

// ---------------------------------------------------------------------------------------------------------------
const failed = results.filter((r) => !r.pass);
console.log(`musicDeliveryReliability: ${results.length - failed.length}/${results.length} passed`);
if (failed.length) { failed.forEach((f) => console.log("  FAILED:", f.name)); process.exit(1); }
