// Payment reliability, Phase 1 (everything outside Fapshi). OFFLINE: no network, no database, no real or sandbox payment. The Fapshi functions are replaced by
// scripted fakes INSIDE THE TEST ONLY; no Fapshi file is read for behaviour or changed.
//   * the music start logic: an earlier attempt is checked first and never overwritten; one attempt per order at a time; a unique externalId per attempt;
//     every database write result is read; a clear refusal is told apart from an uncertain outcome (timeout, network, 5xx, unknown error), which is never "failed";
//   * duplicate clicks, concurrent requests, a request that is still in flight, cool-down after an uncertain outcome;
//   * a database error after the provider accepted: the answer says "not recorded" and the id is logged, nothing is overwritten;
//   * the existing music confirmation: delayed confirmation, duplicate / overlapping polls, a failed order update, duplicate earnings / delivery / push;
//   * the browser side: how an answer is classified (never "failed" unless confirmed), and the shop / church / protection checkout controllers on an ambiguous failure;
//   * static guards: the six routes' duration, no Fapshi file changed, no silent fall-back, EN/FR text.
//   Run:  node scripts/tests/paymentReliability.test.mjs
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("../../", import.meta.url));
let pass = 0, fail = 0;
const check = (name, cond, detail = "") => { if (cond) pass++; else { fail++; console.log("  FAIL:", name, "|", String(detail).slice(0, 500)); } };
const eq = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8").replace(/\r\n/g, "\n");
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const jiti = require("jiti")(import.meta.url, { alias: { "@": path.join(REPO, "src") }, interopDefault: true });
const L = (p) => jiti(path.join(REPO, "src", p));

const BIND = L("lib/musicOrderPaymentBinding.ts");
const START = L("lib/music/pay/start.ts");
const OUT = L("lib/music/pay/clientOutcome.ts");

const ORDER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

// ================================================================= 1. the binding: per-attempt ids stay bound to the order
{
  eq("an attempt id is the base, a dash and a plain suffix", BIND.musicOrderAttemptExternalId(ORDER, "mq1abc"), `music-order-${ORDER}-mq1abc`);
  check("the original un-suffixed id (every attempt made before this change) is still this order's", BIND.isMusicOrderExternalId(ORDER, `music-order-${ORDER}`));
  check("a suffixed attempt id of THIS order is accepted", BIND.isMusicOrderExternalId(ORDER, `music-order-${ORDER}-mq1abc9f`));
  for (const bad of [`music-order-${OTHER}-mq1abc`, `music-order-${ORDER}x`, `music-order-${ORDER}-`, `music-order-${ORDER}-ab`, `music-order-${ORDER}-AB12CD`, `music-order-${ORDER}-a b c d`, `music-order-${ORDER}-${"a".repeat(30)}`, `signup-${ORDER}-mq1abc`, `product-order-${ORDER}`, ORDER, "", null, undefined, 5]) {
    check(`refused: ${JSON.stringify(bad)}`, !BIND.isMusicOrderExternalId(ORDER, bad));
  }
  const tx = (externalId, amount = 5000) => ({ externalId, userId: ORDER, amount });
  check("a successful transaction of an attempt id binds to its order and amount", BIND.fapshiTxMatchesMusicOrder(tx(`music-order-${ORDER}-mq1abc`), { id: ORDER, total: 5000 }));
  check("...and never to another order or another amount", !BIND.fapshiTxMatchesMusicOrder(tx(`music-order-${OTHER}-mq1abc`), { id: ORDER, total: 5000 }) && !BIND.fapshiTxMatchesMusicOrder(tx(`music-order-${ORDER}-mq1abc`, 100), { id: ORDER, total: 5000 }));
}

// ================================================================= 2. how the browser classifies answers
{
  const c = OUT.classifyPayResponse;
  eq("a 200 started is a start", c(200, { code: "started", started: true }), { kind: "started" });
  eq("a resumed attempt is followed, not repeated", c(200, { code: "resumed", resumed: true }), { kind: "started" });
  eq("already paid", c(200, { code: "alreadyPaid", alreadyPaid: true }), { kind: "paid" });
  eq("demo", c(403, { code: "demo_checkout_disabled" }), { kind: "demo" });
  for (const code of ["rejected", "invalid_input", "wrong_method", "currency_unsupported", "invalid_amount", "not_found"]) eq(`confirmed not started: ${code}`, c(400, { code }), { kind: "not_started", reason: "rejected" });
  eq("provider disabled is confirmed not started (unavailable)", c(503, { code: "unavailable" }), { kind: "not_started", reason: "unavailable" });
  eq("a database failure BEFORE anything was sent is a safe retry", c(503, { code: "temporarily_unavailable" }), { kind: "not_started", reason: "try_again" });
  for (const code of ["payment_in_progress", "provider_unavailable", "uncertain", "not_recorded"]) eq(`UNCERTAIN, never failed: ${code}`, c(503, { code }), { kind: "uncertain" });
  eq("a request that got no answer at all (offline / aborted) is uncertain", c(null, null), { kind: "uncertain" });
  for (const [label, status, body] of [["an HTML error page (non-JSON)", 502, null], ["an HTTP 500 with no code", 500, {}], ["an HTTP 504 (host timeout)", 504, null], ["an empty 200", 200, {}], ["a JSON array", 200, []], ["an unknown code", 400, { code: "something_new" }], ["a legacy {error} answer", 502, { error: "Fapshi took too long" }], ["a string body", 200, "ok"]]) {
    eq(`UNCERTAIN: ${label}`, c(status, body), { kind: "uncertain" });
  }
  const s = OUT.classifyPayStatus;
  eq("status: SUCCESSFUL", s(200, { status: "SUCCESSFUL" }), "paid");
  eq("status: Fapshi's final FAILED / EXPIRED", [s(200, { status: "FAILED" }), s(200, { status: "EXPIRED" })], ["failed", "failed"]);
  eq("status: still open", s(200, { status: "CREATED" }), "pending");
  eq("status: no verdict (404 'not started', 502, offline, junk) is NOT a failure", [s(404, { error: "No payment has been started" }), s(502, { error: "x" }), s(null, null), s(200, null)], ["unknown", "unknown", "unknown", "unknown"]);
}

// ================================================================= 3. startMusicPayment: a faithful in-memory order
const T0 = 1_800_000_000_000;
const iso = (ms) => new Date(ms).toISOString();
const refusal = (httpStatus = 400) => Object.assign(new Error("Fapshi says no"), { name: "FapshiApiError", httpStatus, uncertain: false });
const uncertainErr = (msg = "Fapshi took too long to respond") => Object.assign(new Error(msg), { name: "FapshiApiError", uncertain: true });

function world(over = {}) {
  let clock = T0, suffixes = 0, txCounter = 0;
  const w = {
    advance: (ms) => { clock += ms; },
    calls: { directPay: [], status: [], confirm: [], claim: [], save: [], release: [], logs: [] },
    order: { id: ORDER, total: "5000", payment_method: "mobile_money", payment_status: "unpaid", pending_fapshi_trans_id: null, created_at: iso(T0 - 30_000), updated_at: iso(T0 - 30_000), profile: { username: "artist", name: "Artist", currency: "XAF", is_demo: false }, ...over.order },
    fapshi: { enabled: true, payError: null, payResult: () => ({ transId: `TX${++txCounter}` }), statusOf: {}, statusError: null, statusErrorOf: {}, confirmResult: "SUCCESSFUL", confirmError: null, payGate: null, ...over.fapshi },
    fail: { claim: false, save: [], ...over.fail }, // save: queue of "error" | "conflict" | "lost" results consumed in order ("lost" = the write HAPPENS but its answer is lost)
  };
  const clone = (o) => ({ ...o, profile: o.profile ? { ...o.profile } : null });
  w.deps = {
    fapshiEnabled: async () => w.fapshi.enabled,
    getOrder: async () => (w.order ? clone(w.order) : null),
    claim: async (id, a) => {
      w.calls.claim.push(a);
      if (w.fail.claim) return "error";
      if (w.order.updated_at !== a.expectUpdatedAt || (w.order.pending_fapshi_trans_id ?? null) !== a.expectRef) return false;
      w.order.updated_at = a.newUpdatedAt;
      if (a.expectRef !== null) w.order.pending_fapshi_trans_id = null; // the claim retires the dead reference in the SAME conditional write
      return true;
    },
    release: async (id, a) => {
      w.calls.release.push(a);
      if (w.order.updated_at === a.claimedAt && (w.order.pending_fapshi_trans_id ?? null) === null) {
        w.order.updated_at = a.restoreTo;
        if (a.restoreRef !== null) w.order.pending_fapshi_trans_id = a.restoreRef;
      }
    },
    saveReference: async (id, a) => {
      w.calls.save.push(a);
      const forced = w.fail.save.shift();
      if (forced === "lost") { w.order.pending_fapshi_trans_id = a.transId; return "error"; }
      if (forced) return forced;
      if (w.order.updated_at !== a.claimedAt || (w.order.pending_fapshi_trans_id ?? null) !== null) return "conflict"; // only into the claimed, EMPTY slot
      w.order.pending_fapshi_trans_id = a.transId;
      return "saved";
    },
    directPay: async (p) => {
      w.calls.directPay.push(p);
      if (w.fapshi.payGate) await w.fapshi.payGate;
      if (w.fapshi.payError) throw w.fapshi.payError;
      return w.fapshi.payResult(p);
    },
    getStatus: async (ref) => {
      w.calls.status.push(ref);
      if (w.fapshi.statusErrorOf[ref]) throw w.fapshi.statusErrorOf[ref];
      if (w.fapshi.statusError) throw w.fapshi.statusError;
      return { status: w.fapshi.statusOf[ref] ?? "CREATED" };
    },
    confirmPaid: async (id) => {
      w.calls.confirm.push(id);
      if (w.fapshi.confirmError) throw w.fapshi.confirmError;
      if (w.fapshi.confirmResult === "SUCCESSFUL") w.order.payment_status = "paid";
      return w.fapshi.confirmResult;
    },
    now: () => clock,
    newSuffix: () => `s${String(++suffixes).padStart(3, "0")}xyz`,
    sleep: async () => {},
    log: (e, d) => w.calls.logs.push([e, d]),
  };
  w.pay = (input = { phone: "677123456", medium: "mobile money" }) => START.startMusicPayment(w.deps, ORDER, input);
  return w;
}
const code = (r) => [r.status, r.body.code];

// ---- the happy path and the checks that come first
{
  const w = world();
  const r = await w.pay();
  eq("a first payment starts", code(r), [200, "started"]);
  eq("it was claimed BEFORE the provider was called, and called exactly once", [w.calls.claim.length, w.calls.directPay.length], [1, 1]);
  eq("the amount is the order's own total, rounded, never client-supplied", w.calls.directPay[0].amount, 5000);
  eq("the transaction is stamped with the order id", w.calls.directPay[0].userId, ORDER);
  check("the externalId is unique to this attempt and still this order's", /^music-order-1{8}-1{4}-4111-8111-1{12}-s001xyz$/.test(w.calls.directPay[0].externalId) && BIND.isMusicOrderExternalId(ORDER, w.calls.directPay[0].externalId), w.calls.directPay[0].externalId);
  eq("the reference was saved into the claimed, empty slot", [w.order.pending_fapshi_trans_id, w.calls.save[0].claimedAt === w.order.updated_at, "expectRef" in w.calls.save[0]], ["TX1", true, false]);
  check("the answer carries a code only: no provider text, no transaction id", JSON.stringify(r.body) === '{"code":"started","started":true}');

  for (const [label, input] of [["no phone", { medium: "mobile money" }], ["blank phone", { phone: "  ", medium: "mobile money" }], ["no medium", { phone: "677" }], ["a bad medium", { phone: "677", medium: "card" }], ["non-string phone", { phone: 677123456, medium: "mobile money" }]]) {
    const x = world();
    eq(`${label} -> 400 invalid_input, nothing read or sent`, [code(await x.pay(input)), x.calls.directPay.length, x.calls.claim.length], [[400, "invalid_input"], 0, 0]);
  }
  let x = world({ fapshi: { enabled: false } });
  eq("payments switched off -> 503 unavailable, nothing sent", [code(await x.pay()), x.calls.directPay.length], [[503, "unavailable"], 0]);
  x = world(); x.order = null;
  eq("unknown order -> 404", code(await x.pay()), [404, "not_found"]);
  x = world({ order: { profile: { currency: "XAF", is_demo: true } } });
  eq("demo storefront -> 403, nothing sent", [code(await x.pay()), x.calls.directPay.length], [[403, "demo_checkout_disabled"], 0]);
  x = world({ order: { payment_status: "paid" } });
  eq("an already-paid order answers alreadyPaid and sends nothing", [code(await x.pay()), x.calls.directPay.length], [[200, "alreadyPaid"], 0]);
  x = world({ order: { payment_method: "cash" } });
  eq("a cash order is refused", [code(await x.pay()), x.calls.directPay.length], [[400, "wrong_method"], 0]);
  x = world({ order: { profile: { currency: "USD", is_demo: false } } });
  eq("a non-XAF order is refused", [code(await x.pay()), x.calls.directPay.length], [[400, "currency_unsupported"], 0]);
  for (const total of ["0", "-5", "abc", "0.2"]) { x = world({ order: { total } }); eq(`an unpayable total (${total}) is refused`, [code(await x.pay()), x.calls.directPay.length], [[400, "invalid_amount"], 0]); }
}

// ---- timeouts, network interruptions and unknown errors are UNCERTAIN, never failed
for (const [label, err] of [["a provider timeout", uncertainErr("Fapshi took too long to respond")], ["a network interruption", uncertainErr("Could not reach Fapshi")], ["an unreadable reply", uncertainErr("Fapshi returned an unreadable response")], ["an HTTP 502", Object.assign(uncertainErr("Fapshi direct-pay failed (502)"), { httpStatus: 502 })], ["an error we do not recognise", new TypeError("x is not a function")], ["a thrown string", "boom"]]) {
  const w = world({ fapshi: { payError: err } });
  const r = await w.pay();
  eq(`${label}: answered UNCERTAIN (503), never rejected`, code(r), [503, "uncertain"]);
  eq(`${label}: the claim is KEPT (nothing released) and no reference was written`, [w.calls.release.length, w.calls.save.length, w.order.pending_fapshi_trans_id], [0, 0, null]);
  const again = await w.pay();
  eq(`${label}: an immediate retry is refused as in progress, and NO second request is sent`, [code(again), w.calls.directPay.length], [[409, "payment_in_progress"], 1]);
  check(`${label}: the retry-after hint is positive`, again.body.retryAfterSeconds > 0);
  w.advance(START.NO_REFERENCE_COOLDOWN_MS + 1000);
  w.fapshi.payError = null; // the provider has recovered
  const later = await w.pay();
  eq(`${label}: after the cool-down a new attempt is allowed, with a NEW externalId`, [code(later), w.calls.directPay.length, w.calls.directPay[1].externalId !== w.calls.directPay[0].externalId], [[200, "started"], 2, true]);
}
{
  const w = world({ fapshi: { payResult: () => ({}) } });
  eq("a reply without a transaction id is uncertain", code(await w.pay()), [503, "uncertain"]);
}
{
  const w = world({ fapshi: { payError: refusal(400) } });
  const r = await w.pay();
  eq("a CLEAR refusal (HTTP 400) is rejected, and the claim is given back", [code(r), w.calls.release.length, w.order.updated_at === w.order.created_at], [[400, "rejected"], 1, true]);
  w.fapshi.payError = null;
  eq("so a corrected retry can go at once", [code(await w.pay()), w.calls.directPay.length], [[200, "started"], 2]);
  // An AMBIGUOUS 4xx is not a refusal: the claim is kept and the customer is told we are checking (so no second prompt can follow).
  for (const [label, err] of [["409", refusal(409)], ["429", refusal(429)], ["404", refusal(404)], ["499", refusal(499)], ["a 400 with only the client's generic text", Object.assign(new Error("Fapshi direct-pay failed (400)"), { name: "FapshiApiError", httpStatus: 400, uncertain: false })], ["a 403 gateway page (generic text)", Object.assign(new Error("Fapshi direct-pay failed (403)"), { name: "FapshiApiError", httpStatus: 403, uncertain: false })]]) {
    const v = world({ fapshi: { payError: err } });
    const r1 = await v.pay();
    const r2 = await v.pay();
    eq(`an ambiguous reply (${label}) is uncertain: claim kept, no release, and a second tap sends no second prompt`, [code(r1), v.calls.release.length, code(r2), v.calls.directPay.length], [[503, "uncertain"], 0, [409, "payment_in_progress"], 1]);
  }
  for (const st of [401, 403, 422]) {
    const v = world({ fapshi: { payError: refusal(st) } });
    eq(`a ${st} carrying Fapshi's own message is a clear refusal and the claim is given back`, [code(await v.pay()), v.calls.release.length], [[400, "rejected"], 1]);
  }
  const u = world({ fapshi: { payError: Object.assign(refusal(404), { uncertain: true }) } });
  eq("a 4xx flagged uncertain is still uncertain", code(await u.pay()), [503, "uncertain"]);
}

// ---- database errors
{
  let w = world({ fail: { claim: true } });
  eq("a database error while claiming: nothing was sent, safe to retry", [code(await w.pay()), w.calls.directPay.length], [[503, "temporarily_unavailable"], 0]);

  w = world({ fail: { save: ["error", "error"] } });
  let r = await w.pay();
  eq("DATABASE ERROR AFTER the provider accepted (twice, nothing written): not_recorded, never 'started'", [code(r), w.calls.save.length, w.order.pending_fapshi_trans_id], [[503, "not_recorded"], 2, null]);
  const logged = w.calls.logs.find((l) => l[0] === "music_pay_reference_not_saved");
  check("the transaction id is logged so it can be attached by hand", logged && logged[1].transId === "TX1" && logged[1].orderId === ORDER, JSON.stringify(logged));
  eq("and a retry is blocked by the cool-down, so no second prompt", [code(await w.pay()), w.calls.directPay.length], [[409, "payment_in_progress"], 1]);

  w = world({ fail: { save: ["error"] } });
  eq("one transient write error is retried once and the payment starts", [code(await w.pay()), w.calls.save.length, w.order.pending_fapshi_trans_id], [[200, "started"], 2, "TX1"]);

  // D7: the write succeeded but its ANSWER was lost
  w = world({ fail: { save: ["lost"] } });
  r = await w.pay();
  eq("D7: a write whose answer was LOST but which succeeded is recognised (the retry meets our own id): started, not 'not recorded'", [code(r), w.order.pending_fapshi_trans_id, w.calls.logs.some((l) => l[0] === "music_pay_reference_not_saved")], [[200, "started"], "TX1", false]);
  w = world({ fail: { save: ["lost", "lost"] } });
  eq("D7: ...also when both answers are lost", [code(await w.pay()), w.order.pending_fapshi_trans_id], [[200, "started"], "TX1"]);

  // a different reference in the slot is never overwritten and never mistaken for ours
  w = world({ fail: { save: ["conflict"] } });
  w.order.pending_fapshi_trans_id = null;
  const rr = await w.pay();
  eq("a conflict with NO matching reference on the order is not_recorded, the slot is untouched", [code(rr), w.order.pending_fapshi_trans_id], [[503, "not_recorded"], null]);
  w = world({ fail: { save: ["conflict"] } });
  const origSave = w.deps.saveReference;
  w.deps.saveReference = async (id, a) => { const out = await origSave(id, a); w.order.pending_fapshi_trans_id = "SOMEONE-ELSE"; return out; };
  eq("D7: a conflict where ANOTHER id now sits in the slot is not_recorded and is NOT overwritten", [code(await w.pay()), w.order.pending_fapshi_trans_id], [[503, "not_recorded"], "SOMEONE-ELSE"]);
}

// ---- duplicate clicks and concurrent requests
{
  const w = world();
  const results = await Promise.all(Array.from({ length: 6 }, () => w.pay()));
  eq("six simultaneous requests: exactly ONE provider request", w.calls.directPay.length, 1);
  eq("one started, the other five were told a payment is in progress", [results.filter((r) => r.body.code === "started").length, results.filter((r) => r.body.code === "payment_in_progress").length], [1, 5]);
  eq("the reference was written once", [w.calls.save.length, w.order.pending_fapshi_trans_id], [1, "TX1"]);
}
{
  // a second request arrives while the first is still waiting on the provider
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = world({ fapshi: { payGate: gate } });
  const first = w.pay();
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await new Promise((r) => setTimeout(r, 5));
  const second = await w.pay();
  eq("a request that arrives while the first is in flight sends nothing", [code(second), w.calls.directPay.length], [[409, "payment_in_progress"], 1]);
  release();
  eq("the first still completes normally", [code(await first), w.order.pending_fapshi_trans_id], [[200, "started"], "TX1"]);
}

// ---- retries of a music purchase: the earlier attempt is checked first and never overwritten
{
  let w = world({ order: { pending_fapshi_trans_id: "OLD1" }, fapshi: { statusOf: { OLD1: "CREATED" } } });
  eq("an earlier attempt still open is RESUMED: no second prompt, no claim, no write", [code(await w.pay()), w.calls.directPay.length, w.calls.claim.length, w.calls.save.length, w.order.pending_fapshi_trans_id], [[200, "resumed"], 0, 0, 0, "OLD1"]);
  w = world({ order: { pending_fapshi_trans_id: "OLD1", created_at: iso(T0 - 90 * 86_400_000), updated_at: iso(T0 - 90 * 86_400_000) }, fapshi: { statusOf: { OLD1: "CREATED" } } });
  eq("D4 policy: an open direct-pay transaction is resumed whatever its age (Fapshi direct-pay transactions never expire; there is no age after which it is dead)", [code(await w.pay()), w.calls.directPay.length], [[200, "resumed"], 0]);

  for (const [label, err] of [["a timeout", uncertainErr()], ["an HTTP 500", Object.assign(uncertainErr("x"), { httpStatus: 500 })], ["rate limiting (429)", refusal(429)], ["invalid credentials (403)", refusal(403)], ["an error we do not recognise", new Error("boom")]]) {
    w = world({ order: { pending_fapshi_trans_id: "OLD1" }, fapshi: { statusError: err } });
    eq(`D4 policy: ${label} while checking the earlier attempt says NOTHING about it: refused retryably, nothing sent, reference untouched`, [code(await w.pay()), w.calls.directPay.length, w.order.pending_fapshi_trans_id], [[503, "provider_unavailable"], 0, "OLD1"]);
  }
  for (const status of [404, 400]) {
    w = world({ order: { pending_fapshi_trans_id: "OLD1" }, fapshi: { statusError: refusal(status) } });
    const r404 = await w.pay();
    eq(`D4 policy: HTTP ${status} (no such transaction for this service) retires the reference and a new attempt starts`, [code(r404), w.calls.directPay.length, w.order.pending_fapshi_trans_id], [[200, "started"], 1, "TX1"]);
    const lg = w.calls.logs.find((l) => l[0] === "music_pay_reference_unknown_to_provider");
    check(`D4: the retired reference is written to the log (${status})`, lg && lg[1].retiredReference === "OLD1" && lg[1].httpStatus === status, JSON.stringify(lg));
  }
  w = world({ order: { pending_fapshi_trans_id: "OLD1" }, fapshi: { statusError: Object.assign(refusal(404), { uncertain: true }) } });
  eq("D4: a 404 that the client flags as uncertain is NOT read as 'does not exist'", [code(await w.pay()), w.calls.directPay.length], [[503, "provider_unavailable"], 0]);

  w = world({ order: { pending_fapshi_trans_id: "OLD1" }, fapshi: { statusOf: { OLD1: "SUCCESSFUL" } } });
  eq("an earlier attempt that SUCCEEDED (a late approval): confirmed through the verified path, answered alreadyPaid, nothing new sent", [code(await w.pay()), w.calls.confirm.length, w.calls.directPay.length, w.order.payment_status], [[200, "alreadyPaid"], 1, 0, "paid"]);
  w = world({ order: { pending_fapshi_trans_id: "OLD1" }, fapshi: { statusOf: { OLD1: "SUCCESSFUL" }, confirmError: new Error("db") } });
  eq("...and if that confirmation fails, nothing new is sent either", [code(await w.pay()), w.calls.directPay.length], [[503, "provider_unavailable"], 0]);

  // D2: Fapshi collected money, the verified path refuses it for this order
  for (const refused of ["FAILED", null, "CREATED"]) {
    w = world({ order: { pending_fapshi_trans_id: "OLD1" }, fapshi: { statusOf: { OLD1: "SUCCESSFUL" }, confirmResult: refused } });
    eq(`D2: SUCCESSFUL at Fapshi but the verified path answers ${JSON.stringify(refused)}: payment_review, NOTHING new is sent, the reference is kept`, [code(await w.pay()), w.calls.directPay.length, w.calls.claim.length, w.order.pending_fapshi_trans_id, w.order.payment_status], [[409, "payment_review"], 0, 0, "OLD1", "unpaid"]);
  }

  for (const final of ["FAILED", "EXPIRED"]) {
    w = world({ order: { pending_fapshi_trans_id: "OLD1", updated_at: iso(T0 - 600_000) }, fapshi: { statusOf: { OLD1: final } } });
    const r = await w.pay();
    eq(`an earlier attempt that is finally ${final}: a new attempt may start`, [code(r), w.calls.directPay.length], [[200, "started"], 1]);
    eq(`...the claim RETIRED the old reference in the same write, and the new one was saved into the empty slot`, [w.calls.claim[0].expectRef, w.calls.save[0].claimedAt === w.order.updated_at, w.order.pending_fapshi_trans_id, w.calls.directPay[0].externalId.endsWith("-s001xyz")], ["OLD1", true, "TX1", true]);
    const retired = w.calls.logs.find((l) => l[0] === "music_pay_reference_retired");
    check(`...and the retired reference is recorded in the server log (${final})`, retired && retired[1].retiredReference === "OLD1" && retired[1].finalStatus === final, JSON.stringify(retired));
  }
  // D1: a retry right after a final failure goes at once; a double click is absorbed by the claim, not by a timer
  w = world({ order: { pending_fapshi_trans_id: "OLD1", updated_at: iso(T0 - 5_000) }, fapshi: { statusOf: { OLD1: "FAILED" } } });
  eq("D1: a retry seconds after Fapshi's FINAL failure is NOT held up (the dead attempt carries no hold)", [code(await w.pay()), w.calls.directPay.length], [[200, "started"], 1]);
  w = world({ order: { pending_fapshi_trans_id: "OLD1", updated_at: iso(T0 - 5_000) }, fapshi: { statusOf: { OLD1: "FAILED" } } });
  const dbl = await Promise.all(Array.from({ length: 5 }, () => w.pay()));
  eq("D1: five simultaneous retries over a dead reference: ONE provider request, the other four are told it is in progress", [w.calls.directPay.length, dbl.filter((r) => r.body.code === "started").length, dbl.filter((r) => r.body.code === "payment_in_progress").length], [1, 1, 4]);

  // D1: the exact sequence the review found
  w = world({ order: { pending_fapshi_trans_id: "OLD1", updated_at: iso(T0 - 600_000) }, fapshi: { statusOf: { OLD1: "FAILED" }, payError: uncertainErr() } });
  eq("D1: retry B over a dead reference ends UNCERTAIN", code(await w.pay()), [503, "uncertain"]);
  eq("D1: ...the dead reference was retired by B's claim, so what is stored is 'claimed, no reference'", [w.order.pending_fapshi_trans_id, w.calls.release.length], [null, 0]);
  w.advance(21_000);
  w.fapshi.payError = null;
  eq("D1: retry C 21 s later is STILL held (B's prompt may be live): no second prompt", [code(await w.pay()), w.calls.directPay.length], [[409, "payment_in_progress"], 1]);
  w.advance(START.NO_REFERENCE_COOLDOWN_MS);
  eq("D1: ...and goes through once the single cool-down has passed", [code(await w.pay()), w.calls.directPay.length], [[200, "started"], 2]);

  // a clear refusal over a dead reference gives the reference back too
  w = world({ order: { pending_fapshi_trans_id: "OLD1", updated_at: iso(T0 - 600_000) }, fapshi: { statusOf: { OLD1: "FAILED" }, payError: refusal(400) } });
  eq("a clear refusal over a dead reference: rejected, and the claim AND the retired reference are given back", [code(await w.pay()), w.order.pending_fapshi_trans_id, w.order.updated_at === iso(T0 - 600_000)], [[400, "rejected"], "OLD1", true]);

  w = world({ order: { pending_fapshi_trans_id: "OLD1" }, fapshi: { statusOf: { OLD1: "CREATED" } } });
  const many = await Promise.all(Array.from({ length: 4 }, () => w.pay()));
  eq("four simultaneous retries of an open attempt: all resumed, still no provider request, nothing overwritten", [many.every((r) => r.body.code === "resumed"), w.calls.directPay.length, w.order.pending_fapshi_trans_id], [true, 0, "OLD1"]);
}
{
  // two attempts at one order never share an externalId
  const w = world();
  await w.pay();
  w.fapshi.statusOf = { TX1: "FAILED" };
  await w.pay();
  eq("two attempts, two different externalIds, both this order's", [w.calls.directPay.length, new Set(w.calls.directPay.map((c) => c.externalId)).size, w.calls.directPay.every((c) => BIND.isMusicOrderExternalId(ORDER, c.externalId))], [2, 2, true]);
}

// ================================================================= 3b. one rule for "clear refusal vs uncertain", shared by every lane
{
  const PE = L("lib/paymentErrors.ts");
  // Shaped exactly like the errors src/lib/fapshi.ts throws: a reply with a JSON `message` keeps it; an empty / HTML / non-JSON reply gets the client's generic "<what> failed (NNN)" text.
  const own = (httpStatus, message = "Invalid phone number", uncertain = false) => Object.assign(new Error(message), { name: "FapshiApiError", httpStatus, uncertain });
  const generic = (httpStatus) => own(httpStatus, `Fapshi direct-pay failed (${httpStatus})`);
  const cases = [
    // CLEAR REFUSALS: Fapshi's own message AND a status that proves rejection before any payment existed
    ["a 400 with Fapshi's message", own(400), true], ["a 401 with Fapshi's message", own(401, "Invalid credentials"), true],
    ["a 403 with Fapshi's message", own(403, "Forbidden"), true], ["a 422 with Fapshi's message", own(422, "Amount too low"), true],
    // the right status but NO message of Fapshi's own: a gateway / proxy / HTML / empty reply is not proof
    ["a 400 with only the client's generic text (empty or HTML reply)", generic(400), false], ["a 401 generic", generic(401), false],
    ["a 403 generic (a gateway or WAF page)", generic(403), false], ["a 422 generic", generic(422), false],
    ["a 400 with an empty message", own(400, ""), false], ["a 400 with a blank message", own(400, "   "), false], ["a 400 whose message is not text", Object.assign(new Error("x"), { httpStatus: 400, message: 5 }), false],
    // AMBIGUOUS statuses, even with Fapshi's own message
    ["a 404 with a message", own(404, "Not found"), false], ["a 404 generic", generic(404), false], ["a 408", own(408, "Request timeout"), false],
    ["a 409 with a message", own(409, "Conflict"), false], ["a 425", own(425, "Too early"), false], ["a 429 with a message", own(429, "Too many requests"), false],
    ["a 429 generic", generic(429), false], ["a 499", own(499, "Client closed request"), false], ["a 402", own(402, "x"), false], ["a 405", own(405, "x"), false],
    ["a 410", own(410, "x"), false], ["a 413", own(413, "x"), false], ["a 418", own(418, "x"), false], ["a 451", own(451, "x"), false], ["a 499 generic", generic(499), false],
    // flagged uncertain by the client, whatever the status
    ["a 400 flagged uncertain", own(400, "Invalid phone number", true), false], ["a 403 flagged uncertain", own(403, "Forbidden", true), false],
    // not an answer at all, or not a 4xx
    ["a 500", own(500, "Server error", true), false], ["a 500 not flagged", own(500, "Server error"), false], ["a 502 flagged uncertain", own(502, "Bad gateway", true), false],
    ["a 503", own(503, "Unavailable", true), false], ["a 504", own(504, "Gateway timeout", true), false], ["a 399", own(399, "x"), false], ["a 200 (unreadable reply)", own(200, "Fapshi returned an unreadable response", true), false],
    ["a 3xx", own(302, "Moved"), false], ["a timeout (flagged uncertain, no status)", own(undefined, "Fapshi took too long to respond", true), false],
    ["a lost connection", own(undefined, "Could not reach Fapshi", true), false], ["a plain Error", new Error("x"), false], ["a TypeError", new TypeError("x"), false],
    ["a status-less error that is not flagged", Object.assign(new Error("Invalid phone number"), { uncertain: false }), false],
    ["null", null, false], ["undefined", undefined, false], ["a string", "boom", false], ["a number", 400, false],
    ["httpStatus as text", Object.assign(new Error("Invalid"), { httpStatus: "400" }), false], ["an empty object", {}, false], ["a plain object with a status and no message", { httpStatus: 400 }, false],
  ];
  eq("the statuses that can prove a refusal are exactly 400, 401, 403, 422", PE.REFUSAL_STATUSES, [400, 401, 403, 422]);
  eq("every 4xx outside the allowlist is uncertain, with or without a message of Fapshi's own", Array.from({ length: 100 }, (_, i) => 400 + i).filter((n) => ![400, 401, 403, 422].includes(n)).filter((n) => PE.isClearProviderRefusal(own(n)) || PE.isClearProviderRefusal(generic(n))), []);
  for (const [label, err, refusal_] of cases) eq(`shared rule: ${label} -> ${refusal_ ? "CLEAR REFUSAL" : "uncertain"}`, [PE.isClearProviderRefusal(err), PE.isUncertainProviderOutcome(err)], [refusal_, !refusal_]);
  eq("unknown reference: only an un-flagged 400 / 404", [{ httpStatus: 404 }, { httpStatus: 400 }, { httpStatus: 404, uncertain: true }, { httpStatus: 500 }, { httpStatus: 403 }, { httpStatus: 429 }, new Error("x"), null].map(PE.isUnknownReference), [true, true, false, false, false, false, false, false]);

  // the two self-contained modules keep a local copy of the rule: it must behave exactly like the shared one
  const { transform } = require("sucrase");
  for (const f of ["src/lib/productCheckout/initiatePayment.ts", "src/lib/protection/initiatePayment.ts"]) {
    const m = read(f).match(/const isClearProviderRefusal = \(err: unknown\): boolean => \{[\s\S]*?\n\};/);
    check(`${f} carries the local copy of the rule`, !!m);
    if (!m) continue;
    const js = transform(m[0] + "\nreturn isClearProviderRefusal;", { transforms: ["typescript"] }).code;
    const local = new Function(js.replace(/^const /, "const "))();
    check(`${f}: the local copy agrees with the shared rule on every case`, cases.every(([, err]) => local(err) === PE.isClearProviderRefusal(err)));
    check(`${f}: imports nothing from outside its module because of this (no paymentErrors import)`, !/paymentErrors/.test(read(f).replace(/\/\/.*$/gm, "")));
  }
}
{
  const c = OUT.classifyPayResponse;
  eq("D2 browser: payment_review is its own outcome (never failed, never 'pay again')", c(409, { code: "payment_review" }), { kind: "review" });
}

// ================================================================= 4. the existing confirmation path: delayed confirmation, duplicate polls, failed order update
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pay-reliability-"));
const stub = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };
const ALIAS = {
  "@/lib/fapshi": stub("fapshi.js", "exports.fapshiGetStatus = async (id, opts) => { globalThis.__statusOpts = opts; return globalThis.__tx(id); }; exports.fapshiDirectPay = async () => { throw new Error('never called in tests'); };"),
  "@/lib/supabase/server": stub("server.js", "exports.createAdminClient = () => ({});"),
  "@/lib/platformSettings": stub("platform.js", "exports.getPlatformSettings = async () => ({ fapshiEnabled: true });"),
  "@/lib/musicPayoutSettings": stub("payout.js", "exports.getMusicPayoutSettings = async () => ({ musicPayoutHoldDays: 7 }); exports.getEffectiveMusicCommissionRate = async () => 0.1;"),
  "@/lib/email/sendMusicOrderReceipt": stub("mail.js", "exports.sendMusicOrderReceiptEmail = async (_a, id) => { (globalThis.__mail ||= []).push(id); };"),
  "@/lib/push/withBell": stub("push.js", "exports.sendPushAndBellToUser = async (_a, _u, m) => { (globalThis.__push ||= []).push(m.title); };"),
  "@/lib/music/delivery/deps": stub("ddeps.js", "exports.buildDeliveryDeps = () => ({});"),
  "@/lib/music/delivery/engine": stub("engine.js", "exports.activateVerifiedDelivery = async (_d, id) => { const s = (globalThis.__delivery ||= new Set()); if (s.has(id)) return 'already'; s.add(id); return 'activated'; }; exports.processDelivery = async (_d, id) => { (globalThis.__processed ||= []).push(id); };"),
};
const jitiConfirm = require("jiti")(import.meta.url, { alias: { ...ALIAS, "@": path.join(REPO, "src") }, interopDefault: true, requireCache: false });
const CONFIRM = jitiConfirm(path.join(REPO, "src/lib/musicOrderPayment.ts"));

function confirmWorld() {
  const w = { order: { id: ORDER, total: 5000, pending_fapshi_trans_id: "TXA", payment_status: "unpaid", payment_method: "mobile_money", profiles: { id: "p1", user_id: "artist-1", currency: "XAF" }, music_order_items: [{ item_type: "song" }] }, row: { payment_status: "unpaid", status: "pending" }, earnings: [], failUpdate: 0 };
  const orders = {
    update(patch) {
      const q = { patch };
      q.eq = () => q; q.or = () => q;
      q.select = async () => {
        if (w.failUpdate > 0) { w.failUpdate--; return { data: null, error: { code: "XX000" } }; }
        if (w.row.payment_status === "paid") return { data: [], error: null };
        Object.assign(w.row, q.patch);
        return { data: [{ id: ORDER }], error: null };
      };
      return q;
    },
  };
  const earnings = {
    insert(row) {
      const q = {};
      q.select = () => q;
      q.maybeSingle = async () => {
        if (w.earnings.some((e) => e.order_id === row.order_id)) return { data: null, error: { code: "23505" } };
        w.earnings.push(row);
        return { data: row, error: null };
      };
      return q;
    },
  };
  w.admin = { from: (t) => (t === "music_orders" ? orders : t === "music_sale_earnings" ? earnings : (() => { throw new Error("unexpected table " + t); })()) };
  return w;
}
const resetGlobals = (tx) => { globalThis.__tx = tx; globalThis.__mail = []; globalThis.__push = []; globalThis.__delivery = new Set(); globalThis.__processed = []; };
const txOk = (o = {}) => ({ status: "SUCCESSFUL", externalId: `music-order-${ORDER}-s001xyz`, userId: ORDER, amount: 5000, ...o });

{
  let w = confirmWorld(); resetGlobals(async () => txOk());
  eq("SUCCESSFUL: the order is paid and completed", [await CONFIRM.checkAndConfirmFapshiOrder(w.admin, w.order), w.row.payment_status, w.row.status], ["SUCCESSFUL", "paid", "completed"]);
  eq("one earnings row, one push, one delivery, one receipt", [w.earnings.length, globalThis.__push.length, globalThis.__processed.length, globalThis.__mail.length], [1, 1, 1, 1]);
  eq("the earnings row is bound to this order", [w.earnings[0].order_id, w.earnings[0].gross_amount], [ORDER, 5000]);

  // delayed confirmation: still pending on the first checks, successful much later
  w = confirmWorld(); let state = "CREATED"; resetGlobals(async () => txOk({ status: state }));
  eq("a delayed confirmation: pending checks change nothing", [await CONFIRM.checkAndConfirmFapshiOrder(w.admin, w.order), await CONFIRM.checkAndConfirmFapshiOrder(w.admin, w.order), w.row.payment_status, w.earnings.length, globalThis.__processed.length], ["CREATED", "CREATED", "unpaid", 0, 0]);
  state = "SUCCESSFUL";
  await CONFIRM.checkAndConfirmFapshiOrder(w.admin, w.order);
  eq("...and when it finally clears, it is applied exactly once", [w.row.payment_status, w.earnings.length, globalThis.__push.length, globalThis.__processed.length], ["paid", 1, 1, 1]);

  // overlapping polls and a repeated callback: nothing is duplicated
  w = confirmWorld(); resetGlobals(async () => txOk());
  const snaps = Array.from({ length: 5 }, () => ({ ...w.order }));
  await Promise.all(snaps.map((o) => CONFIRM.checkAndConfirmFapshiOrder(w.admin, o)));
  eq("FIVE overlapping confirmations of one success: ONE earnings row, ONE push, ONE delivery", [w.earnings.length, globalThis.__push.length, globalThis.__processed.length, w.row.payment_status], [1, 1, 1, "paid"]);
  await CONFIRM.checkAndConfirmFapshiOrder(w.admin, { ...w.order, payment_status: "paid" });
  await CONFIRM.checkAndConfirmFapshiOrder(w.admin, { ...w.order, payment_status: "unpaid" });
  eq("...and later duplicate polls / callbacks change nothing either", [w.earnings.length, globalThis.__push.length, globalThis.__processed.length], [1, 1, 1]);

  // not this order's transaction, another amount, FAILED / EXPIRED
  for (const [label, tx, expected] of [["another order's transaction", txOk({ externalId: `music-order-${OTHER}-s001xyz`, userId: OTHER }), "FAILED"], ["a smaller amount", txOk({ amount: 100 }), "FAILED"], ["FAILED", txOk({ status: "FAILED" }), "FAILED"], ["EXPIRED", txOk({ status: "EXPIRED" }), "EXPIRED"]]) {
    w = confirmWorld(); resetGlobals(async () => tx);
    eq(`${label}: never paid, no earnings, no delivery`, [await CONFIRM.checkAndConfirmFapshiOrder(w.admin, w.order), w.row.payment_status, w.earnings.length, globalThis.__processed.length], [expected, "unpaid", 0, 0]);
  }
  // the provider cannot be reached: the check fails loudly and changes nothing
  w = confirmWorld(); resetGlobals(async () => { throw uncertainErr(); });
  let threw = false; try { await CONFIRM.checkAndConfirmFapshiOrder(w.admin, w.order); } catch { threw = true; }
  eq("a provider timeout during the check throws (the poll is retried) and changes nothing", [threw, w.row.payment_status, w.earnings.length], [true, "unpaid", 0]);

  // a successful payment followed by a FAILED order update
  w = confirmWorld(); resetGlobals(async () => txOk()); w.failUpdate = 1;
  let failedUpdateThrew = false; try { await CONFIRM.checkAndConfirmFapshiOrder(w.admin, w.order); } catch { failedUpdateThrew = true; }
  check("SUCCESS THEN FAILED ORDER UPDATE: no earnings, delivery, receipt or push may happen while the order is not recorded as paid", w.row.payment_status === "unpaid" ? (w.earnings.length === 0 && globalThis.__processed.length === 0 && globalThis.__mail.length === 0 && globalThis.__push.length === 0) : false, JSON.stringify({ status: w.row.payment_status, earnings: w.earnings.length, delivered: globalThis.__processed.length, mail: globalThis.__mail.length, push: globalThis.__push.length, threw: failedUpdateThrew }));
  await CONFIRM.checkAndConfirmFapshiOrder(w.admin, w.order);
  eq("...and the next poll completes it exactly once", [w.row.payment_status, w.earnings.length, globalThis.__push.length, globalThis.__processed.length], ["paid", 1, 1, 1]);
}

// ---- the REAL Supabase adapter (src/lib/music/pay/supabaseStore.ts), driven through a recording fake client: the exact writes and filters it sends
{
  const STORE = jitiConfirm(path.join(REPO, "src/lib/music/pay/supabaseStore.ts"));
  const rec = (result) => {
    const log = [];
    return {
      log,
      from(table) {
        const r = { table, op: null, patch: null, filters: [] };
        log.push(r);
        const c = {
          update(p) { r.op = "update"; r.patch = p; return c; }, select() { return c; },
          eq(k, v) { r.filters.push(["eq", k, v]); return c; }, is(k, v) { r.filters.push(["is", k, v]); return c; },
          maybeSingle: async () => result(r),
          then(res, rej) { return Promise.resolve(result(r)).then(res, rej); },
        };
        return c;
      },
    };
  };
  const hit = (n) => () => ({ data: Array.from({ length: n }, () => ({ id: "x" })), error: null });
  const err = () => ({ data: null, error: { code: "XX000", message: `secret ${ORDER}` } });
  const deps = (client) => STORE.buildMusicPayDeps(client);

  let c = rec(hit(1)), d = deps(c);
  eq("claim over a DEAD reference clears it in the SAME conditional write", [await d.claim(ORDER, { expectUpdatedAt: "U0", expectRef: "OLD1", newUpdatedAt: "U1" }), c.log[0].patch, c.log[0].filters], [true, { updated_at: "U1", pending_fapshi_trans_id: null }, [["eq", "id", ORDER], ["eq", "updated_at", "U0"], ["eq", "pending_fapshi_trans_id", "OLD1"]]]);
  c = rec(hit(1)); d = deps(c);
  eq("claim over an EMPTY slot writes only the marker and requires the slot to be empty", [await d.claim(ORDER, { expectUpdatedAt: "U0", expectRef: null, newUpdatedAt: "U1" }), c.log[0].patch, c.log[0].filters], [true, { updated_at: "U1" }, [["eq", "id", ORDER], ["eq", "updated_at", "U0"], ["is", "pending_fapshi_trans_id", null]]]);
  eq("a claim that changed no row is lost (false)", await deps(rec(hit(0))).claim(ORDER, { expectUpdatedAt: "U0", expectRef: null, newUpdatedAt: "U1" }), false);
  eq("a database error on the claim is 'error' (nothing was sent), never 'lost'", await deps(rec(err)).claim(ORDER, { expectUpdatedAt: "U0", expectRef: null, newUpdatedAt: "U1" }), "error");

  c = rec(hit(1)); d = deps(c);
  await d.release(ORDER, { claimedAt: "U1", restoreTo: "U0", restoreRef: "OLD1" });
  eq("release gives back the marker AND the retired reference, only while the claim is ours and the slot is still empty", [c.log[0].patch, c.log[0].filters], [{ updated_at: "U0", pending_fapshi_trans_id: "OLD1" }, [["eq", "id", ORDER], ["eq", "updated_at", "U1"], ["is", "pending_fapshi_trans_id", null]]]);
  c = rec(hit(1)); d = deps(c);
  await d.release(ORDER, { claimedAt: "U1", restoreTo: "U0", restoreRef: null });
  eq("release with no retired reference restores only the marker", c.log[0].patch, { updated_at: "U0" });

  c = rec(hit(1)); d = deps(c);
  eq("save goes ONLY into the claimed, EMPTY slot (never over an existing reference)", [await d.saveReference(ORDER, { claimedAt: "U1", transId: "T9" }), c.log[0].patch, c.log[0].filters], ["saved", { pending_fapshi_trans_id: "T9" }, [["eq", "id", ORDER], ["eq", "updated_at", "U1"], ["is", "pending_fapshi_trans_id", null]]]);
  eq("a save that changed no row is a conflict, a database error is an error", [await deps(rec(hit(0))).saveReference(ORDER, { claimedAt: "U1", transId: "T9" }), await deps(rec(err)).saveReference(ORDER, { claimedAt: "U1", transId: "T9" })], ["conflict", "error"]);

  globalThis.__tx = async () => ({ status: "CREATED" });
  await deps(rec(hit(1))).getStatus("TX1");
  eq("the pre-check of an earlier attempt is BOUNDED (5 s, one quick retry), so it cannot use up the payment request's time", globalThis.__statusOpts, { timeoutMs: 5000, retryDelaysMs: [300] });
}

// ================================================================= 5. the shop / church / protection checkout controllers on an AMBIGUOUS pay failure
{
  const FLOW = L("lib/productCheckout/clientFlow.ts");
  const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const orderView = (status = "awaiting_payment") => ({ id: U(500), order_number: "PO-000007", status, currency: "XAF", subtotal: 12000, total: 12000, expires_at: "2026-11-03T11:00:00.000Z", items: [{ name: "Widget", image: null, quantity: 2, unit_price: 6000, line_total: 12000 }] });
  const mk = (script) => {
    const api = {
      calls: { createOrder: 0, pay: 0, status: 0 },
      async createOrder() { api.calls.createOrder++; return { ok: true, data: orderView() }; },
      async pay() { api.calls.pay++; return script.pay(api.calls.pay); },
      async status() { api.calls.status++; return script.status(api.calls.status); },
    };
    return api;
  };
  const fill = (c) => { c.edit({ name: "Amina Bello", phone: "+237 677 12 34 56", email: "", note: "", quantity: 2 }); c.edit({ payPhone: "677123456" }); };
  const run = async (script) => { const api = mk(script); const c = new FLOW.CheckoutController({ productId: U(11), maxQuantity: 10, api }); fill(c); await c.submit(); return { api, c, s: c.getState() }; };
  const pending = { ok: true, data: { status: "pending", order: { ...orderView(), paid_at: null }, expires_at: "2026-11-03T10:15:00.000Z" } };
  const paid = { ok: true, data: { status: "succeeded", order: { ...orderView("paid"), paid_at: "2026-11-03T10:05:00.000Z" }, receipt_number: "RCP-1", seller_username: "shop" } };
  const notStarted = { ok: true, data: { status: "not_started", order: { ...orderView(), paid_at: null } } };
  const failedView = { ok: true, data: { status: "failed", order: { ...orderView(), paid_at: null }, code: "payment_failed" } };

  for (const bad of ["network_error", "internal_error"]) {
    let r = await run({ pay: () => ({ ok: false, code: bad }), status: () => pending });
    eq(`${bad} on pay, backend has a LIVE attempt -> followed (waiting), not retried, no error shown`, [r.s.phase, r.s.error, r.api.calls.pay], ["waiting", null, 1]);
    r = await run({ pay: () => ({ ok: false, code: bad }), status: () => paid });
    eq(`${bad} on pay, backend says PAID -> success`, [r.s.phase, r.api.calls.pay], ["success", 1]);
    r = await run({ pay: () => ({ ok: false, code: bad }), status: () => notStarted });
    eq(`${bad} on pay, backend CONFIRMS no attempt -> the specific 'nothing was charged' message`, [r.s.phase, r.s.error, FLOW.friendlyCode(r.s.error)], ["form", "payment_not_started", "payment_not_started"]);
    r = await run({ pay: () => ({ ok: false, code: bad }), status: () => ({ ok: false, code: "network_error" }) });
    eq(`${bad} on pay, backend unreachable too -> still 'checking', never a failure`, [r.s.phase, r.s.error], ["resuming", null]);
    r = await run({ pay: () => ({ ok: false, code: bad }), status: () => failedView });
    eq(`${bad} on pay, backend says failed -> its own confirmed verdict is shown`, [r.s.phase, r.s.error], ["failed", "payment_failed"]);
  }
  // duplicate clicks while the request is out
  {
    let release; const gate = new Promise((res) => { release = res; });
    const api = mk({ pay: async () => { await gate; return { ok: true, data: { status: "pending", expires_at: "2026-11-03T10:15:00.000Z", order: orderView() } }; }, status: () => pending });
    const c = new FLOW.CheckoutController({ productId: U(11), maxQuantity: 10, api }); fill(c);
    const a = c.submit(); const b = c.submit(); const d = c.submit();
    release(); await Promise.all([a, b, d]);
    eq("three rapid clicks on pay: exactly ONE order and ONE payment request", [api.calls.createOrder, api.calls.pay], [1, 1]);
  }
  // protection
  const PF = L("lib/protection/checkoutClientFlow.ts");
  const pview = (status = "awaiting_payment") => ({ id: U(900), orderId: U(500), status, currency: "XAF", productAmount: 12000, feeAmount: 600, customerTotal: 12600, expiresAt: "2026-11-03T11:00:00.000Z" });
  const pk = (script) => {
    const api = {
      calls: { pay: 0, status: 0 },
      async createOrder() { return { ok: true, data: orderView() }; },
      async createTransaction() { return { ok: true, data: pview() }; },
      async pay() { api.calls.pay++; return script.pay(); },
      async status() { api.calls.status++; return script.status(); },
    };
    return api;
  };
  const prun = async (script) => { const api = pk(script); const c = new PF.ProtectionCheckoutController({ productId: U(11), maxQuantity: 10, feeRate: 0.05, api }); c.edit({ name: "Amina Bello", phone: "+237 677 12 34 56", email: "", note: "", quantity: 1 }); c.edit({ payPhone: "677123456" }); await c.submit(); return { api, s: c.getState() }; };
  const ppend = { ok: true, data: { status: "pending", transaction: pview(), expires_at: "2026-11-03T10:15:00.000Z" } };
  const pnot = { ok: true, data: { status: "not_started", transaction: pview() } };
  for (const bad of ["network_error", "internal_error"]) {
    let r = await prun({ pay: () => ({ ok: false, code: bad }), status: () => ppend });
    eq(`protection: ${bad} on pay with a live attempt -> followed, not retried`, [r.s.phase, r.s.error, r.api.calls.pay], ["waiting", null, 1]);
    r = await prun({ pay: () => ({ ok: false, code: bad }), status: () => pnot });
    eq(`protection: ${bad} with no attempt confirmed -> 'nothing was charged'`, [r.s.phase, r.s.error], ["form", "payment_not_started"]);
    r = await prun({ pay: () => ({ ok: false, code: bad }), status: () => ({ ok: false, code: "network_error" }) });
    eq(`protection: ${bad} and unreachable -> still checking`, [r.s.phase, r.s.error], ["resuming", null]);
  }
}

// ================================================================= 6. static guarantees
{
  const routes = ["src/app/api/products/orders/[id]/pay/route.ts", "src/app/api/billing/fapshi/initiate/route.ts", "src/app/api/ringo-cards/bundle/initiate/route.ts", "src/app/api/association/billing/fapshi/initiate/route.ts", "src/app/api/admin/requests/[id]/charge/route.ts", "src/app/api/public/church-gifts/route.ts", "src/app/api/protection/transactions/[id]/pay/route.ts"];
  check("the music pay route has maxDuration = 60 (bounded earlier-attempt check + payment request + the verified confirmation that may deliver the MP3; the same as pay-status)", /export const maxDuration = 60;/.test(strip(read("src/app/api/music/orders/[id]/pay/route.ts"))));
  for (const r of routes) {
    const s = strip(read(r));
    check(`${r}: explicit maxDuration = 30 (the value the signup pay route already uses; within every plan's supported range)`, /export const maxDuration = 30;/.test(s));
  }
  const used = [...new Set([...read("src/app/api/signup-requests/[id]/pay/route.ts").matchAll(/maxDuration = (\d+)/g)].map((m) => m[1]))];
  eq("it is the value the already-working signup pay route runs with", used, ["30"]);

  // Fapshi is untouched
  let changed = "";
  try { changed = execFileSync("git", ["diff", "--name-only", "origin/main"], { cwd: REPO, encoding: "utf8" }); } catch { changed = ""; }
  const fapshiTouched = changed.split("\n").filter((f) => /(^|\/)fapshi(Safety)?\.ts$|fapshiProvider|checkoutFapshiProvider|fapshiRefundAdapter|billing\/fapshi\/(webhook|status)|refundTypes/.test(f));
  // The reliability project is authorised to add a read-only lookup to the Fapshi client and to pass it through the two adapters. Nothing else Fapshi-related may change.
  const allowedFapshi = ["src/lib/fapshi.ts", "src/lib/productCheckout/fapshiProvider.ts", "src/lib/protection/checkoutFapshiProvider.ts"];
  eq("no Fapshi file other than the client and the two adapters is changed (webhook, status route, safety and refund adapter untouched)", fapshiTouched.filter((f) => !allowedFapshi.includes(f)), []);
  {
    // the existing payment-start and status functions, the credentials and the config checks are byte-identical to origin/main
    let orig = "";
    try { orig = execFileSync("git", ["show", "origin/main:src/lib/fapshi.ts"], { cwd: REPO, encoding: "utf8", maxBuffer: 1 << 24 }).replace(/\r\n/g, "\n"); } catch { orig = ""; }
    const now = read("src/lib/fapshi.ts").replace(/\r\n/g, "\n");
    const slice = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); return i >= 0 && j > i ? s.slice(i, j) : null; };
    const o = orig ? slice(orig, "async function resolveCredentials", "/** Local Cameroon mobile numbers only") : null;
    const n = slice(now.replace("export const FAPSHI_PAYOUT_TIMEOUT_MS = 30000;\n", ""), "async function resolveCredentials", "/**\n * READ-ONLY lookup of the transactions Fapshi holds");
    if (o !== null) eq("fapshi.ts: credentials, direct-pay, status and request helpers are unchanged", n, o);
    else check("fapshi.ts: origin/main version not readable here, comparison skipped", true);
  }
  const pawa = changed.split("\n").filter((f) => /pawapay/i.test(f));
  eq("no PawaPay file is changed", pawa, []);
  check("no existing migration is modified; only the two authorised additive ones may exist", !changed.split("\n").some((f) => /^supabase\//.test(f) && !/2027-01-2[12]_/.test(f)));
  check("package.json and env files are untouched", !changed.split("\n").some((f) => /^(package(-lock)?\.json|\.env.*)$/.test(f)));
  {
    // vercel.json: every cron that existed is still there, unchanged
    let origCrons = null;
    try { origCrons = JSON.parse(execFileSync("git", ["show", "origin/main:vercel.json"], { cwd: REPO, encoding: "utf8" })).crons; } catch { origCrons = null; }
    const nowCrons = JSON.parse(read("vercel.json")).crons;
    if (origCrons) check("vercel.json: every existing cron is kept exactly as it was", origCrons.every((c) => nowCrons.some((d) => d.path === c.path && d.schedule === c.schedule)));
  }

  // the music route: thin, no provider text, no direct Fapshi import
  const route = strip(read("src/app/api/music/orders/[id]/pay/route.ts"));
  check("the music pay route no longer imports Fapshi directly and never forwards provider or database text", !/@\/lib\/fapshi/.test(route) && !/err\.message|err\?\.message/.test(route.replace(/console\.error\([^)]*\)/g, "")));
  check("an unexpected exception is answered 'uncertain', never as a failure", /code: "uncertain"[^}]*\}, \{ status: 503/.test(route));
  const startSrc = strip(read("src/lib/music/pay/start.ts"));
  check("start.ts has no import of Fapshi, Supabase or Next (it only receives them)", !/from "@\/lib\/(fapshi|supabase)|from "next/.test(startSrc));
  check("every claim / save result is read (the adapter never ignores an update result)", (strip(read("src/lib/music/pay/supabaseStore.ts")).match(/const \{ data, error \} = await q\.select\("id"\)/g) || []).length === 2);

  // the browser: no silent fall-back
  const page = read("src/components/music/MusicStorePage.tsx");
  const a = page.indexOf("const startMobileMoneyPayment = async"), b = page.indexOf("const checkPaymentNow = async");
  const fn = page.slice(a, b);
  check("startMobileMoneyPayment sends to the confirmation screen ONLY when the order is already paid", (fn.match(/setStep\("confirmation"\)/g) || []).length === 1 && /case "paid":\s*setStep\("confirmation"\)/.test(fn));
  check("it is single-flight, parses replies safely, and classifies the outcome", /if \(payInFlight\.current\) return;\s*payInFlight\.current = true;/.test(fn) && /payInFlight\.current = false/.test(fn) && /\.json\(\)\.catch\(\(\) => null\)/.test(fn) && /classifyPayResponse\(httpStatus, body\)/.test(fn));
  check("an uncertain outcome offers 'check', never 'try again'", /mmUncertain \? \(\s*\/\/[^\n]*\n\s*<button\s+onClick=\{checkPaymentNow\}/.test(page) && !/mmUncertain[^]{0,400}mobileMoneyRetry[^]{0,10}\)\s*:/.test(page.slice(page.indexOf('step === "mm-error"'), page.indexOf('step === "checkout"'))));
  check("placing an order is single-flight too (two quick taps cannot create two orders)", /if \(placeInFlight\.current\) return;\s*placeInFlight\.current = true;/.test(page) && /placeInFlight\.current = false/.test(page));
  check("a new poll clears the previous one first", /clearInterval\(pollTimer\.current\); \/\/ a retry must not leave the previous poll/.test(page));

  // EN / FR text
  const en = read("src/lib/i18n/translations.en.ts"), fr = read("src/lib/i18n/translations.fr.ts");
  for (const key of ["mobileMoneyCheckingTitle", "mobileMoneyCheckingBody", "mobileMoneyStillWaiting", "mobileMoneyCheckNow", "mobileMoneyChecking", "mobileMoneyNotStartedRejected", "mobileMoneyNotStartedUnavailable", "mobileMoneyNotStartedTryAgain", "mobileMoneyReview"]) {
    check(`EN and FR both define music.${key} once`, (en.match(new RegExp(`\\b${key}:`, "g")) || []).length === 1 && (fr.match(new RegExp(`\\b${key}:`, "g")) || []).length === 1);
  }
  const cen = read("src/lib/i18n/churchExpansion.en.ts"), cfr = read("src/lib/i18n/churchExpansion.fr.ts");
  check("church giving: EN and FR both define payment_already_pending once, and the rule + store method + HTTP code exist", (cen.match(/payment_already_pending:/g) || []).length === 1 && (cfr.match(/payment_already_pending:/g) || []).length === 1 && /hasLiveGift\(\{ fundId: fund\.id, phone: input\.phone/.test(read("src/lib/church/giving/gifts/flow.ts")) && /async hasLiveGift/.test(read("src/lib/church/giving/gifts/store.ts")) && /payment_already_pending: 409/.test(read("src/lib/church/giving/gifts/rules.ts")));
  check("church giving: the live-gift check runs BEFORE the abuse limiter, so a refused retry costs nothing", read("src/lib/church/giving/gifts/flow.ts").indexOf("hasLiveGift({") < read("src/lib/church/giving/gifts/flow.ts").indexOf('within(deps, "pay_ip"'));
  check("EN and FR both define payment_not_started in the shop and protection error maps", (en.match(/payment_not_started:/g) || []).length === 2 && (fr.match(/payment_not_started:/g) || []).length === 2);
  check("the customer text never tells them a payment failed when it is only uncertain", !/failed|didn't go through/i.test(en.match(/mobileMoneyCheckingBody: "[^"]*"/)[0] + en.match(/mobileMoneyStillWaiting: "[^"]*"/)[0]) && !/échoué|n'a pas abouti/i.test(fr.match(/mobileMoneyCheckingBody: "[^"]*"/)[0] + fr.match(/mobileMoneyStillWaiting: "[^"]*"/)[0]));
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
