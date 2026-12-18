// Payment reliability: RECOVERY of a payment whose Fapshi transaction id was never stored, across Music, Shop, Protection, Church Giving and the plan lanes. OFFLINE: no network, no database,
// no real or sandbox payment. The Fapshi client runs against a recording fake fetch with stubbed settings; every lane runs against in-memory fakes.
//   * the new Fapshi lookup is read-only (GET), guarded like every other Fapshi call, and payout / balance are now bounded;
//   * the matcher accepts ONE transaction only (same reference, user, amount, collection) and never guesses between several;
//   * each lane stores a recovered id ONLY through a conditional write and then verifies it the normal way; none / ambiguous / failed lookups change nothing;
//   * an unknown or failed lookup never marks anything failed or paid, and never invites a second payment;
//   * plan lanes: unique reference per attempt, placeholder recovery, no placeholder ever sent to Fapshi, a recovered row is verified (status + amount) before it is applied.
//   Run:  node scripts/tests/paymentRecovery.test.mjs
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("../../", import.meta.url));
let pass = 0, fail = 0;
const check = (name, cond, detail = "") => { if (cond) pass++; else { fail++; console.log("  FAIL:", name, "|", String(detail).slice(0, 500)); } };
const eq = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8").replace(/\r\n/g, "\n");
const jiti = require("jiti")(import.meta.url, { alias: { "@": path.join(REPO, "src") }, interopDefault: true });
const L = (p) => jiti(path.join(REPO, "src", p));

const REC = L("lib/fapshiRecovery.ts");
const tx = (o = {}) => ({ transId: "T1", status: "CREATED", transType: "Collection", amount: 5000, externalId: "ext-1", userId: "u1", ...o });
const q = (o = {}) => ({ userId: "u1", amount: 5000, isAttemptExternalId: (e) => e === "ext-1", ...o });

// ================================================================= 1. the matcher
{
  eq("one matching transaction", REC.matchAttemptTransactions([tx()], q()), { kind: "one", transId: "T1" });
  eq("the same transaction listed twice is still one", REC.matchAttemptTransactions([tx(), tx()], q()), { kind: "one", transId: "T1" });
  eq("two DIFFERENT transactions with the same reference are ambiguous: nothing is guessed", REC.matchAttemptTransactions([tx(), tx({ transId: "T2" })], q()), { kind: "ambiguous", count: 2 });
  eq("no transaction with the reference: none (NOT proof that nothing was charged)", REC.matchAttemptTransactions([tx({ externalId: "other" })], q()), { kind: "none" });
  eq("an empty list: none", REC.matchAttemptTransactions([], q()), { kind: "none" });
  eq("a different amount is not this attempt", REC.matchAttemptTransactions([tx({ amount: 5001 })], q()), { kind: "none" });
  eq("a different user is not this attempt", REC.matchAttemptTransactions([tx({ userId: "u2" })], q()), { kind: "none" });
  eq("money going OUT (a payout) is never matched", REC.matchAttemptTransactions([tx({ transType: "Payout" })], q()), { kind: "none" });
  eq("a transaction without a type is still matched when everything else agrees", REC.matchAttemptTransactions([tx({ transType: undefined })], q()), { kind: "one", transId: "T1" });
  eq("a transaction with no userId reported is matched on reference and amount", REC.matchAttemptTransactions([tx({ userId: null })], q()), { kind: "one", transId: "T1" });
  eq("an empty transaction id is ignored", REC.matchAttemptTransactions([tx({ transId: "" })], q()), { kind: "none" });
  eq("the accept filter (e.g. ignore finished attempts) narrows several attempts to one", REC.matchAttemptTransactions([tx({ status: "FAILED", transId: "OLD" }), tx({ transId: "NEW" })], q({ accept: (t) => t.status !== "FAILED" })), { kind: "one", transId: "NEW" });
  eq("not a list: unknown", REC.matchAttemptTransactions(null, q()), { kind: "unknown" });
  eq("a lookup that throws is unknown, never an error", await REC.lookupAttemptTransaction(async () => { throw new Error("boom"); }, q()), { kind: "unknown" });
  eq("a lookup that answers is matched", await REC.lookupAttemptTransaction(async (u) => (u === "u1" ? [tx()] : []), q()), { kind: "one", transId: "T1" });
}

// ================================================================= 2. the Fapshi client: read-only lookup, guarded, and bounded payout / balance
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fapshi-recovery-"));
const stubPath = path.join(tmp, "platformSettings.stub.cjs");
fs.writeFileSync(stubPath, "module.exports = { getPlatformSettings: async () => globalThis.__settings };");
const jitiWired = require("jiti")(import.meta.url, { alias: { "@/lib/platformSettings": stubPath, "@": path.join(REPO, "src") }, interopDefault: true, cache: false, requireCache: false });
const F = jitiWired(path.join(REPO, "src/lib/fapshi.ts"));
const S = L("lib/fapshiSafety.ts");
const LIVE = S.LIVE_BASE_URL;
const realFetch = globalThis.fetch;
let requests = [];
let reply = () => ({ ok: true, status: 200, text: async () => "[]" });
globalThis.fetch = async (url, init) => { requests.push({ url: String(url), init }); const r = reply(); if (r instanceof Error) throw r; return r; };
const settings = (o = {}) => ({ fapshiEnabled: true, fapshiTestMode: false, fapshiApiUser: "user-x", fapshiApiKey: "key-x", fapshiPayoutApiUser: null, fapshiPayoutApiKey: null, fapshiBaseUrl: LIVE, fapshiCredentialSource: { collection: "database", payout: "database" }, ...o });
const baseEnv = { NODE_ENV: process.env.NODE_ENV, VERCEL_ENV: process.env.VERCEL_ENV };
const setEnv = (e) => { for (const k of Object.keys(baseEnv)) delete process.env[k]; Object.assign(process.env, e); };
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), json: async () => body });
const rejects = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
try {
  setEnv({ VERCEL_ENV: "production", NODE_ENV: "production" });
  globalThis.__settings = settings();
  requests = []; reply = () => json(200, [{ transId: "T9", externalId: "ext-9", amount: 100 }]);
  const list = await F.fapshiListTransactionsByUser("user/with space");
  eq("lookup: a GET to /transaction/<encoded userId> on the configured host, with the same credential headers as every other call", [requests.length, requests[0].url, requests[0].init.method, requests[0].init.headers.apiuser, requests[0].init.body], [1, `${LIVE}/transaction/user%2Fwith%20space`, "GET", "user-x", undefined]);
  eq("lookup: returns the list", list, [{ transId: "T9", externalId: "ext-9", amount: 100 }]);
  requests = []; reply = () => json(200, { message: "not a list" });
  let e = await rejects(() => F.fapshiListTransactionsByUser("u"));
  check("lookup: an unexpected shape is an UNCERTAIN error, never an empty list", e?.name === "FapshiApiError" && e.uncertain === true);
  requests = []; reply = () => json(403, { message: "forbidden" });
  e = await rejects(() => F.fapshiListTransactionsByUser("u"));
  check("lookup: 403 is an error (not an empty list)", e?.httpStatus === 403);
  requests = []; reply = () => json(500, {});
  e = await rejects(() => F.fapshiListTransactionsByUser("u", { retryDelaysMs: [] }));
  check("lookup: 5xx is an uncertain error", e?.httpStatus === 500 && e.uncertain === true);
  requests = []; reply = () => new Error("network down");
  e = await rejects(() => F.fapshiListTransactionsByUser("u", { retryDelaysMs: [] }));
  check("lookup: a lost connection is an uncertain error", e?.name === "FapshiApiError" && e.uncertain === true);
  check("lookup: every request it made was a GET", requests.every((r) => r.init.method === "GET"));
  // guarded like the other calls: live outside production is refused BEFORE any request
  setEnv({ NODE_ENV: "development" }); requests = []; reply = () => json(200, []);
  e = await rejects(() => F.fapshiListTransactionsByUser("u"));
  check("lookup: the safety guard applies (live host outside production sends NO request)", e?.code === "fapshi_live_outside_production" && requests.length === 0);
  setEnv({ VERCEL_ENV: "production", NODE_ENV: "production" });

  // payout and balance are bounded now; their success and error shapes are unchanged
  requests = []; reply = () => json(200, { transId: "P1", message: "ok" });
  const payout = await F.fapshiPayout({ amount: 500, phone: "677123456", medium: "mobile money" });
  check("payout: still POSTs to /payout and returns the answer", payout.transId === "P1" && requests[0].url === `${LIVE}/payout` && requests[0].init.method === "POST");
  check("payout: the request now carries an abort signal (it can no longer hang)", typeof requests[0].init.signal?.aborted === "boolean");
  requests = []; reply = () => json(400, { message: "Insufficient balance" });
  e = await rejects(() => F.fapshiPayout({ amount: 500, phone: "677123456", medium: "mobile money" }));
  check("payout: a refusal keeps Fapshi's message and httpStatus (so callers still tell a clear refusal from an unknown outcome)", e?.message === "Insufficient balance" && e.httpStatus === 400);
  reply = () => new Error("network down");
  e = await rejects(() => F.fapshiPayout({ amount: 500, phone: "677123456", medium: "mobile money" }));
  check("payout: a lost connection is UNCERTAIN and carries no httpStatus (outcome unknown), exactly as before", e?.uncertain === true && e.httpStatus === undefined);
  reply = () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("bad json"); } });
  e = await rejects(() => F.fapshiPayout({ amount: 500, phone: "677123456", medium: "mobile money" }));
  check("payout: an unreadable 2xx is still thrown (the request reached Fapshi: unknown, not failed)", !!e);
  requests = []; reply = () => json(200, { service: "s", balance: 12000, currency: "XAF" });
  const bal = await F.fapshiGetBalance();
  check("balance: still a GET to /balance, answer unchanged, now bounded", bal.balance === 12000 && requests[0].url === `${LIVE}/balance` && requests[0].init.method === "GET" && typeof requests[0].init.signal?.aborted === "boolean");
  reply = () => json(403, { message: "ip not allowed" });
  e = await rejects(() => F.fapshiGetBalance());
  check("balance: a refusal keeps Fapshi's message", e?.message === "ip not allowed");
  // the existing payment request and status check are untouched
  requests = []; reply = () => json(200, { transId: "T1", message: "ok" });
  await F.fapshiDirectPay({ amount: 500, phone: "677123456", medium: "mobile money", userId: "u", externalId: "e" });
  check("direct-pay: unchanged (POST /direct-pay, one request, never retried)", requests.length === 1 && requests[0].url === `${LIVE}/direct-pay` && requests[0].init.method === "POST");
} finally {
  globalThis.fetch = realFetch;
}

// ================================================================= 3. shop (product checkout)
{
  const server = L("lib/supabase/server.ts");
  void server;
  const CHECK = L("lib/productCheckout/checkPayment.ts");
  const NOW = Date.parse("2027-01-10T12:00:00Z");
  const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
  const mk = (over = {}, lookup = { kind: "one", transId: "FT1" }, status = { status: "CREATED", amount: 5000 }) => {
    const order = { id: "o1", order_number: 1, profile_id: "p1", customer_id: null, customer_name: "n", customer_phone: "6", currency: "XAF", subtotal: 5000, total: 5000, status: "awaiting_payment", expires_at: iso(-3_600_000), paid_at: null, stock_released_at: null, created_at: iso(120_000) };
    const pay = { id: "pay1", provider: "fapshi", provider_transaction_id: null, external_id: "pp-pay1", target_type: "product_order", target_id: "o1", profile_id: "p1", customer_id: null, amount: 5000, currency: "XAF", payer_medium: "mobile money", status: "pending", provider_status: "UNCERTAIN", failure_reason: "provider_uncertain", expires_at: iso(-600_000), confirmed_at: null, created_at: iso(120_000), ...over };
    const s = { payments: [pay], updates: [], statusAsked: [], lookups: [], failed: false };
    const deps = {
      store: {
        getOrder: async () => ({ order, items: [] }), getProfile: async () => ({ username: "x" }), listPayments: async () => s.payments.map((p) => ({ ...p })),
        updatePayment: async (id, patch, expect) => { s.updates.push([id, patch, expect]); const p = s.payments.find((x) => x.id === id); if (!p || !expect.includes(p.status)) return false; Object.assign(p, patch); return true; },
        releaseOrder: async () => true, updateOrder: async () => true,
      },
      provider: {
        getStatus: async (id) => { s.statusAsked.push(id); return status; },
        findAttempt: async (a) => { s.lookups.push(a); if (lookup instanceof Error) throw lookup; return lookup; },
      },
      now: () => new Date(NOW), newId: () => "x", log: () => {},
    };
    return { deps, s };
  };
  let w = mk();
  let r = await CHECK.checkProductPayment(w.deps, "5f1d3a53-4d6a-4f3f-9d7b-0e8e8a3b6c11");
  eq("shop: the lookup asks about THIS attempt (user = the order, reference = the attempt's, amount = what was owed)", w.s.lookups, [{ userId: "o1", externalId: "pp-pay1", amount: 5000 }]);
  eq("shop: exactly one match stores the id (conditionally) and the normal status check then runs on it", [w.s.payments[0].provider_transaction_id, w.s.payments[0].provider_status, w.s.statusAsked], ["FT1", "CREATED", ["FT1"]]);
  eq("shop: nothing is marked paid or failed by the recovery itself (provider says still open)", [w.s.payments[0].status, r.ok && r.data.status], ["pending", "pending"]);
  for (const [name, lk] of [["none", { kind: "none" }], ["ambiguous", { kind: "ambiguous", count: 2 }], ["unknown", { kind: "unknown" }], ["a throwing lookup", new Error("x")]]) {
    w = mk({}, lk);
    await CHECK.checkProductPayment(w.deps, "5f1d3a53-4d6a-4f3f-9d7b-0e8e8a3b6c11");
    eq(`shop: ${name} changes nothing (no write at all, no id stored, no status asked, still pending, never failed)`, [w.s.updates.length, w.s.payments[0].provider_transaction_id, w.s.statusAsked, w.s.payments[0].status], [0, null, [], "pending"]);
  }
  w = mk({ created_at: iso(10_000) });
  await CHECK.checkProductPayment(w.deps, "5f1d3a53-4d6a-4f3f-9d7b-0e8e8a3b6c11");
  eq("shop: an attempt younger than 45 s (maybe still inside its own request) is not looked up", w.s.lookups.length, 0);
  w = mk({ provider_status: null });
  await CHECK.checkProductPayment(w.deps, "5f1d3a53-4d6a-4f3f-9d7b-0e8e8a3b6c11");
  eq("shop: only an attempt marked UNCERTAIN is looked up", w.s.lookups.length, 0);
  w = mk({ provider_transaction_id: "ALREADY" });
  await CHECK.checkProductPayment(w.deps, "5f1d3a53-4d6a-4f3f-9d7b-0e8e8a3b6c11");
  eq("shop: an attempt that already has an id is never looked up or overwritten", [w.s.lookups.length, w.s.payments[0].provider_transaction_id], [0, "ALREADY"]);
  w = mk({ status: "expired" });
  await CHECK.checkProductPayment(w.deps, "5f1d3a53-4d6a-4f3f-9d7b-0e8e8a3b6c11");
  eq("shop: a recently EXPIRED uncertain attempt is still recovered (a late approval is real money)", [w.s.payments[0].provider_transaction_id, w.s.payments[0].status], ["FT1", "expired"]);
  w = mk({ status: "failed" });
  await CHECK.checkProductPayment(w.deps, "5f1d3a53-4d6a-4f3f-9d7b-0e8e8a3b6c11");
  eq("shop: a payment already recorded as failed is not looked up", w.s.lookups.length, 0);
  const noFind = mk(); delete noFind.deps.provider.findAttempt;
  r = await CHECK.checkProductPayment(noFind.deps, "5f1d3a53-4d6a-4f3f-9d7b-0e8e8a3b6c11");
  check("shop: a provider without the lookup behaves exactly as before", r.ok && noFind.s.updates.length === 0);
  // the verified success path: a recovered id that Fapshi confirms with the WRONG amount is not settled by the recovery itself
  const pol = read("src/lib/productCheckout/checkPayment.ts");
  check("shop: the recovery never calls settlement; only the existing verified status path does", pol.indexOf("findAttempt") < pol.indexOf("settleProductPayment(deps, p.id, { amount: tx.amount })") && !/findAttempt[^]{0,900}settleProductPayment/.test(pol.slice(pol.indexOf("1b."), pol.indexOf("// 2. Ask the provider"))));
}

// ================================================================= 4. protection
{
  const CHECK = L("lib/protection/checkPayment.ts");
  const NOW = Date.parse("2027-01-10T12:00:00Z");
  const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
  const TX = "5f1d3a53-4d6a-4f3f-9d7b-0e8e8a3b6c11";
  const mk = (lookup = { kind: "one", transId: "PT1" }) => {
    const txn = { id: TX, status: "awaiting_payment", customer_total: 5000, currency: "XAF", target_id: "o1", profile_id: "p1", customer_id: null, expires_at: iso(-3_600_000), created_at: iso(120_000), product_amount: 5000, protection_fee_amount: 0, protection_fee_rate: 0 };
    const pay = { id: "pp1", protection_transaction_id: TX, provider: "fapshi", provider_transaction_id: null, external_id: "pt-pp1", profile_id: "p1", customer_id: null, amount: 5000, currency: "XAF", payer_medium: "mobile money", status: "pending", provider_status: "UNCERTAIN", failure_reason: "provider_uncertain", expires_at: iso(-600_000), confirmed_at: null, created_at: iso(120_000) };
    const s = { payments: [pay], lookups: [], statusAsked: [] };
    const deps = {
      store: {
        getProtectionTransaction: async () => txn, getOrder: async () => ({ id: "o1", status: "awaiting_payment", expires_at: iso(-3_600_000) }), listProtectionPayments: async () => s.payments.map((p) => ({ ...p })),
        updateProtectionPayment: async (id, patch, expect) => { const p = s.payments.find((x) => x.id === id); if (!p || !expect.includes(p.status)) return false; Object.assign(p, patch); return true; },
        releaseOrder: async () => true, updateOrder: async () => true,
      },
      provider: { getStatus: async (id) => { s.statusAsked.push(id); return { status: "CREATED", amount: 5000 }; }, findAttempt: async (a) => { s.lookups.push(a); return lookup; } },
      transition: async () => ({ ok: true }), now: () => new Date(NOW), newId: () => "x", log: () => {},
    };
    return { deps, s };
  };
  let w = mk();
  await CHECK.checkProtectionPayment(w.deps, TX);
  eq("protection: the lookup asks about THIS attempt (user = the protection transaction)", w.s.lookups, [{ userId: TX, externalId: "pt-pp1", amount: 5000 }]);
  eq("protection: exactly one match stores the id and the normal check runs on it", [w.s.payments[0].provider_transaction_id, w.s.statusAsked, w.s.payments[0].status], ["PT1", ["PT1"], "pending"]);
  for (const lk of [{ kind: "none" }, { kind: "ambiguous", count: 2 }, { kind: "unknown" }]) {
    w = mk(lk);
    await CHECK.checkProtectionPayment(w.deps, TX);
    eq(`protection: ${lk.kind} changes nothing`, [w.s.payments[0].provider_transaction_id, w.s.statusAsked, w.s.payments[0].status], [null, [], "pending"]);
  }
  const src = read("src/lib/protection/reconcile.ts") + read("src/app/api/cron/reconcile-protection-payments/route.ts");
  check("protection sweep exists, goes through checkProtectionPayment and is bearer-protected", src.includes("checkProtectionPayment(deps, id)") && src.includes("CRON_SECRET") && src.includes("timingSafeEqual"));
  const sweep = L("lib/protection/reconcile.ts");
  const w2 = mk();
  w2.deps.store.listReconcilableProtectionTransactionIds = async () => [TX, TX];
  const sum = await sweep.reconcileProtectionPayments(w2.deps);
  eq("protection sweep: examines each transaction once and recovers the lost id", [sum.examined, sum.pending, w2.s.payments[0].provider_transaction_id], [1, 1, "PT1"]);
}

// ================================================================= 5. church giving
{
  const FLOW = L("lib/church/giving/gifts/flow.ts");
  const NOW = Date.parse("2027-01-10T12:00:00Z");
  const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
  const mk = (over = {}, lookup = { kind: "one", transId: "CG1" }, status = { status: "CREATED", amount: 3000 }) => {
    const gift = { id: "g1", receipt_number: 1, profile_id: "p1", fund_id: "f1", fund_kind: "offering", amount_xaf: 3000, is_anonymous: false, donor_name: null, donor_email: null, payer_phone: "670000001", payer_medium: "mobile money", language: "en", external_id: "cg-g1", provider_transaction_id: null, status: "pending", provider_status: "UNCERTAIN", failure_reason: "provider_uncertain", access_token_hash: "h", expires_at: iso(-600_000), confirmed_at: null, receipt_emailed_at: null, created_at: iso(120_000), ...over };
    const s = { gift, lookups: [], statusAsked: [], settled: 0 };
    const deps = {
      store: {
        getGift: async () => ({ ...s.gift }),
        updateGift: async (id, patch, expect) => { if (!expect.includes(s.gift.status)) return false; Object.assign(s.gift, patch); return true; },
        settle: async () => { s.settled++; return { status: "succeeded", settled_now: true, earning: true }; },
        claimReceiptEmail: async () => false, getChurch: async () => null,
      },
      provider: { getStatus: async (id) => { s.statusAsked.push(id); return status; }, findAttempt: async (a) => { s.lookups.push(a); return lookup; } },
      now: () => new Date(NOW), newId: () => "x", newToken: () => ({ token: "t", hash: "h" }), log: () => {},
    };
    return { deps, s };
  };
  let w = mk();
  let after = await FLOW.refreshGift(w.deps, { ...w.s.gift });
  eq("church: the lookup asks about THIS gift (user = the gift id, reference = cg-<id>, amount = the gift)", w.s.lookups, [{ userId: "g1", externalId: "cg-g1", amount: 3000 }]);
  eq("church: exactly one match stores the id and the normal check then runs on it (still open, not failed)", [after.provider_transaction_id, w.s.statusAsked, after.status, w.s.settled], ["CG1", ["CG1"], "pending", 0]);
  w = mk({}, { kind: "one", transId: "CG1" }, { status: "SUCCESSFUL", amount: 3000 });
  after = await FLOW.refreshGift(w.deps, { ...w.s.gift });
  eq("church: a recovered id that Fapshi reports SUCCESSFUL is settled by the existing atomic settlement", [w.s.settled, w.s.statusAsked], [1, ["CG1"]]);
  for (const lk of [{ kind: "none" }, { kind: "ambiguous", count: 2 }, { kind: "unknown" }]) {
    w = mk({}, lk);
    after = await FLOW.refreshGift(w.deps, { ...w.s.gift });
    eq(`church: ${lk.kind} changes nothing (no id, no settlement, not failed)`, [after.provider_transaction_id, w.s.statusAsked, w.s.settled, after.status], [null, [], 0, "pending"]);
  }
  w = mk({ created_at: iso(10_000) });
  await FLOW.refreshGift(w.deps, { ...w.s.gift });
  eq("church: a gift younger than 45 s is not looked up", w.s.lookups.length, 0);
  w = mk({ status: "expired" });
  after = await FLOW.refreshGift(w.deps, { ...w.s.gift });
  eq("church: a recently expired uncertain gift is still recovered", [after.provider_transaction_id, after.status], ["CG1", "expired"]);
  // atomic one-live-attempt: the unique-violation path answers "payment already pending", and stale rows are expired before the insert
  const storeSrc = read("src/lib/church/giving/gifts/store.ts") + read("src/lib/church/giving/gifts/flow.ts");
  check("church: a unique violation on the one-live-attempt index maps to payment_already_pending", storeSrc.includes('error.code === "23505" && m.includes("church_gifts_one_live_attempt_idx")') && storeSrc.includes('inserted.reason === "live_attempt") return fail("payment_already_pending")'));
  check("church: stale live rows are expired (conditionally) immediately before the insert", storeSrc.indexOf("expireStaleLive({ fundId: fund.id") < storeSrc.indexOf("const inserted = await deps.store.insertGift(row)"));
  const mig = read("supabase/migrations/2027-01-21_church_gifts_one_live_attempt.sql");
  check("church migration: one partial unique index only, additive, stops (changing nothing) if duplicates exist", /create unique index church_gifts_one_live_attempt_idx on public\.church_gifts \(fund_id, payer_phone\) where status in \('initiated', 'pending'\)/.test(mig) && mig.includes("raise exception") && !/\b(drop|delete|truncate|alter table)\b/i.test(mig.replace(/--.*$/gm, "")));
}

// ================================================================= 6. music
{
  const MR = L("lib/music/pay/recover.ts");
  const NOW = Date.parse("2027-01-10T12:00:00Z");
  const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
  const order = (o = {}) => ({ id: "ord1", total: 5000, payment_method: "mobile_money", payment_status: "unpaid", pending_fapshi_trans_id: null, created_at: iso(600_000), updated_at: iso(120_000), ...o });
  const mk = (lookup = { kind: "one", transId: "MT1" }, attachOk = true) => {
    const s = { finds: [], attaches: [], logs: [] };
    return { s, deps: { find: async (qq) => { s.finds.push(qq); return typeof lookup === "function" ? lookup(qq) : lookup; }, attach: async (id, a) => { s.attaches.push([id, a]); return attachOk; }, now: () => NOW, log: (e, d) => s.logs.push([e, d]) } };
  };
  let w = mk();
  eq("music: an order with a claim and no reference is recovered and attached conditionally on its marker", [await MR.recoverMusicReference(w.deps, order()), w.s.attaches], ["attached", [["ord1", { expectUpdatedAt: order().updated_at, transId: "MT1" }]]]);
  const qq = w.s.finds[0];
  check("music: the lookup is for the order's own attempts (user = the order id, amount = the total, reference = music-order-<id>-<suffix>)", qq.userId === "ord1" && qq.amount === 5000 && qq.isAttemptExternalId("music-order-ord1-abc123") && !qq.isAttemptExternalId("music-order-ord2-abc123") && !qq.isAttemptExternalId("music-order-ord1x") );
  check("music: finished attempts (FAILED / EXPIRED) of the same order are ignored, live and successful ones are not", qq.accept({ status: "FAILED" }) === false && qq.accept({ status: "EXPIRED" }) === false && qq.accept({ status: "SUCCESSFUL" }) === true && qq.accept({ status: "CREATED" }) === true);
  for (const [name, lk, expect] of [["none", { kind: "none" }, "nothing"], ["unknown", { kind: "unknown" }, "nothing"], ["ambiguous", { kind: "ambiguous", count: 2 }, "ambiguous"]]) {
    w = mk(lk);
    eq(`music: ${name} attaches nothing`, [await MR.recoverMusicReference(w.deps, order()), w.s.attaches.length], [expect, 0]);
  }
  w = mk({ kind: "one", transId: "MT1" }, false);
  eq("music: a lost race on the conditional attach is not recovered (nothing overwritten)", await MR.recoverMusicReference(w.deps, order()), "nothing");
  for (const [name, o] of [["already holds a reference", { pending_fapshi_trans_id: "X" }], ["already paid", { payment_status: "paid" }], ["never claimed (nothing was ever sent)", { updated_at: iso(600_000) }], ["claimed 10 s ago (may still be in flight)", { updated_at: iso(10_000) }], ["not mobile money", { payment_method: "card" }]]) {
    w = mk();
    eq(`music: an order that ${name} is not looked up`, [await MR.recoverMusicReference(w.deps, order(o)), w.s.finds.length], ["nothing", 0]);
  }
  // start.ts: an order with a claim and no reference is recovered BEFORE any new prompt can be sent
  const START = L("lib/music/pay/start.ts");
  const sendLog = [];
  const base = (over = {}) => {
    const o = { id: "ord1", total: 5000, payment_method: "mobile_money", payment_status: "unpaid", pending_fapshi_trans_id: null, created_at: iso(600_000), updated_at: iso(300_000), profile: { currency: "XAF", is_demo: false, name: "A" } };
    const st = { order: o, pay: 0 };
    return {
      st,
      deps: {
        fapshiEnabled: async () => true, getOrder: async () => ({ ...st.order }),
        claim: async () => true, release: async () => undefined, saveReference: async () => "saved",
        directPay: async () => { st.pay++; sendLog.push("pay"); return { transId: "NEW" }; },
        getStatus: async () => ({ status: "CREATED" }), confirmPaid: async () => "CREATED",
        recoverReference: async () => { st.order.pending_fapshi_trans_id = "MT1"; return "attached"; },
        now: () => NOW, newSuffix: () => "s1", sleep: async () => undefined, log: () => undefined, ...over,
      },
    };
  };
  let b = base();
  let res = await START.startMusicPayment(b.deps, "ord1", { phone: "677123456", medium: "mobile money" });
  eq("music start: a recovered, still-open attempt is RESUMED and no second prompt is sent", [res.body.code, b.st.pay], ["resumed", 0]);
  b = base({ recoverReference: async () => "ambiguous" });
  res = await START.startMusicPayment(b.deps, "ord1", { phone: "677123456", medium: "mobile money" });
  eq("music start: several candidate transactions go to review, nothing new is sent", [res.status, res.body.code, b.st.pay], [409, "payment_review", 0]);
  b = base({ recoverReference: async () => "nothing" });
  res = await START.startMusicPayment(b.deps, "ord1", { phone: "677123456", medium: "mobile money" });
  eq("music start: when nothing is found the existing behaviour is unchanged (a new attempt may start)", [res.body.code, b.st.pay], ["started", 1]);
  b = base({ recoverReference: async () => { throw new Error("x"); } });
  res = await START.startMusicPayment(b.deps, "ord1", { phone: "677123456", medium: "mobile money" });
  eq("music start: a failing recovery is treated as 'nothing found' (never an error to the customer)", [res.body.code], ["started"]);
  b = base({ recoverReference: undefined });
  res = await START.startMusicPayment(b.deps, "ord1", { phone: "677123456", medium: "mobile money" });
  eq("music start: without the recovery dependency the flow is exactly as before", [res.body.code, b.st.pay], ["started", 1]);
  const sweepSrc = read("src/lib/music/delivery/sweep.ts");
  check("music sweep: lost references are recovered before pending payments are verified (verification stays the existing path)", sweepSrc.indexOf("recoverLostReferences(admin") < sweepSrc.indexOf("confirmPendingPayments(admin, 20"));
  const route = read("src/app/api/music/orders/[id]/pay-status/route.ts");
  check("music pay-status: recovery is throttled and the attached reference goes through checkAndConfirmFapshiOrder", route.includes("RECOVERY_RETRY_MS") && route.indexOf("recoverMusicReference") < route.indexOf("checkAndConfirmFapshiOrder(admin"));
}

// ================================================================= 7. plan lanes: unique reference, placeholder recovery
{
  const PLAN = L("lib/billing/fapshiPlanPayment.ts");
  const RP = L("lib/billing/reconcilePlanPayments.ts");
  const ext = PLAN.planAttemptExternalId("11111111-1111-1111-1111-111111111111_pro_monthly", "attempt-abc123");
  eq("plan: the attempt's own id is the reference's suffix", ext, "11111111-1111-1111-1111-111111111111_pro_monthly_abc123");
  const long = PLAN.planAttemptExternalId("x".repeat(200), "attempt-" + "a".repeat(18));
  check("plan: always valid for Fapshi (100 characters at most, only [a-zA-Z0-9_-]) and still ends with the attempt id", long.length <= 100 && /^[a-zA-Z0-9_-]+$/.test(long) && long.endsWith("_" + "a".repeat(18)));
  check("plan: characters Fapshi would reject are replaced", /^[a-zA-Z0-9_-]+$/.test(PLAN.planAttemptExternalId("a:b c", "attempt-1")));
  check("plan: two attempts never share a reference", PLAN.planAttemptExternalId("b", "attempt-1") !== PLAN.planAttemptExternalId("b", "attempt-2"));

  const NOW = Date.parse("2027-01-10T12:00:00Z");
  const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
  const U = "11111111-1111-1111-1111-111111111111";
  const mk = (rows, o = {}) => {
    const s = { asked: [], applied: [], failed: [], attached: [], finds: [] };
    const deps = {
      listPending: async () => rows,
      findAttempt: o.noFind ? undefined : async (qq) => { s.finds.push(qq); return o.lookup ?? { kind: "one", transId: "FT1" }; },
      attach: async (a) => { s.attached.push(a); return o.attachOk ?? true; },
      getStatus: async (id) => { s.asked.push(id); return o.status ?? { status: "SUCCESSFUL", amount: 5000 }; },
      apply: async (id) => { s.applied.push(id); return { applied: true }; },
      markFailed: async (id) => { s.failed.push(id); },
      now: () => NOW,
    };
    return { s, deps };
  };
  const ph = (o = {}) => ({ id: "r1", user_id: U, provider_transaction_id: "attempt-abc123", amount: 5000, created_at: iso(300_000), ...o });
  let w = mk([ph()]);
  let out = await RP.reconcilePlanPayments(w.deps);
  eq("plan sweep: a placeholder row is recovered, attached conditionally, then verified and applied through the normal path", [out.recovered, w.s.attached, w.s.asked, w.s.applied], [1, [{ rowId: "r1", placeholder: "attempt-abc123", transId: "FT1" }], ["FT1"], ["FT1"]]);
  const f = w.s.finds[0];
  check("plan sweep: the lookup is for this user, this amount and only references ending with this attempt's own id", f.userId === U && f.amount === 5000 && f.isAttemptExternalId(`${U}_pro_monthly_abc123`) && !f.isAttemptExternalId(`${U}_pro_monthly_zzz`) && !f.isAttemptExternalId("other_pro_monthly_abc123"));
  check("plan sweep: the placeholder text is NEVER sent to Fapshi as a transaction id", !w.s.asked.some((x) => x.startsWith("attempt-")));
  w = mk([ph()], { status: { status: "SUCCESSFUL", amount: 4999 } });
  out = await RP.reconcilePlanPayments(w.deps);
  eq("plan sweep: a recovered transaction with the WRONG amount is not applied", [out.recovered, out.amountMismatch, w.s.applied], [1, 1, []]);
  w = mk([ph()], { status: { status: "CREATED", amount: 5000 } });
  out = await RP.reconcilePlanPayments(w.deps);
  eq("plan sweep: a recovered transaction that is still open stays pending (never failed, never applied)", [out.stillOpen, w.s.applied, w.s.failed], [1, [], []]);
  for (const lk of [{ kind: "none" }, { kind: "unknown" }, { kind: "ambiguous", count: 2 }]) {
    w = mk([ph()], { lookup: lk });
    out = await RP.reconcilePlanPayments(w.deps);
    eq(`plan sweep: ${lk.kind} leaves the row pending and untouched (counted, never failed)`, [w.s.attached, w.s.asked, w.s.failed, out.recovered, out.ambiguous], [[], [], [], 0, lk.kind === "ambiguous" ? 1 : 0]);
  }
  w = mk([ph({ created_at: iso(300_000) })], { attachOk: false });
  out = await RP.reconcilePlanPayments(w.deps);
  eq("plan sweep: a lost race on the conditional attach is not counted as recovered and nothing is verified", [out.recovered, w.s.asked], [0, []]);
  w = mk([ph({ created_at: iso(10_000) })]);
  out = await RP.reconcilePlanPayments(w.deps);
  eq("plan sweep: an attempt younger than 45 s is not looked up", w.s.finds.length, 0);
  w = mk([ph({ user_id: null })]);
  out = await RP.reconcilePlanPayments(w.deps);
  eq("plan sweep: a placeholder row without a user cannot be matched and is skipped", w.s.finds.length, 0);
  w = mk([ph({ provider_transaction_id: "manual-abc" })]);
  out = await RP.reconcilePlanPayments(w.deps);
  eq("plan sweep: manual rows are never sent to Fapshi", [w.s.asked, w.s.finds.length], [[], 0]);
  w = mk(Array.from({ length: 14 }, (_, i) => ph({ id: "r" + i, provider_transaction_id: "attempt-" + i })), { lookup: { kind: "none" } });
  out = await RP.reconcilePlanPayments(w.deps);
  eq("plan sweep: lookups are bounded per run", w.s.finds.length, 10);
  w = mk([ph({ created_at: iso(1_200_000) })], { noFind: true });
  out = await RP.reconcilePlanPayments(w.deps);
  eq("plan sweep: without the lookup dependency the old behaviour holds (placeholder only counted)", [out.placeholdersStale, out.recovered, w.s.asked], [1, 0, []]);
  const cron = read("src/app/api/cron/reconcile-plan-payments/route.ts");
  check("plan cron: the attach is conditional on the placeholder and on pending", cron.includes('.eq("provider_transaction_id", placeholder)') && cron.includes('.eq("status", "pending")'));
  const vercel = JSON.parse(read("vercel.json"));
  check("vercel.json: both new sweeps are scheduled once a day", ["/api/cron/reconcile-plan-payments", "/api/cron/reconcile-protection-payments"].every((p) => vercel.crons.some((c) => c.path === p && /^[0-9]+ [0-9]+ \* \* \*$/.test(c.schedule))));
}

// ================================================================= 8. attempt history is best-effort and carries no personal data
{
  const server = L("lib/supabase/server.ts");
  const inserts = [];
  let throwing = false;
  server.createAdminClient = () => ({ from: (t) => ({ insert: async (row) => { if (throwing) throw new Error("table missing"); inserts.push([t, row]); return { error: null }; } }) });
  const PA = L("lib/paymentAttempts.ts");
  const settle = () => new Promise((r) => setTimeout(r, 20));
  PA.recordAttemptFromLog("product_provider_direct_pay_failed", { orderId: "o1", paymentId: "p1", uncertain: true, error: "apikey=secret 677123456" });
  PA.recordAttemptFromLog("product_provider_direct_pay_failed", { orderId: "o1", paymentId: "p2", uncertain: false });
  PA.recordAttemptFromLog("music_pay_reference_not_saved", { orderId: "m1", transId: "TX9", reason: "conflict" });
  PA.recordAttemptFromLog("music_lost_reference_recovered", { orderId: "m1", attached: false });
  PA.recordAttemptFromLog("not_a_payment_event", { orderId: "x" });
  PA.recordAttemptFromLog("church_gift_lost_reference_ambiguous", { giftId: "g1", matches: 2 });
  await settle();
  eq("history: listed events are recorded with the right lane, subject and event (an unsaved recovery and unknown events are not)", inserts.map(([t, r]) => [t, r.lane, r.subject_id, r.event, r.provider_transaction_id]), [
    ["payment_attempts", "shop", "p1", "uncertain", null],
    ["payment_attempts", "shop", "p2", "rejected", null],
    ["payment_attempts", "music", "m1", "not_recorded", "TX9"],
    ["payment_attempts", "church_gift", "g1", "needs_review", null],
  ]);
  check("history: no provider text, phone number, name or secret is ever stored", !JSON.stringify(inserts).match(/apikey|secret|677123456/));
  throwing = true;
  PA.recordAttemptFromLog("plan_pay_outcome_uncertain", { rowId: "r1" });
  await settle();
  check("history: a failing database never throws into the payment", true);
  const mig = read("supabase/migrations/2027-01-22_payment_attempts.sql");
  check("history migration: additive, append-only trigger, RLS on, API roles revoked", mig.includes("enable row level security") && mig.includes("revoke all on public.payment_attempts from anon, authenticated") && mig.includes("append-only") && !/\bdrop\s+(table|column|index|trigger)\b/i.test(mig.replace(/--.*$/gm, "")));
  for (const f of ["2027-01-21_church_gifts_one_live_attempt", "2027-01-22_payment_attempts"]) {
    check(`${f}: verification and rollback scripts exist`, fs.existsSync(path.join(REPO, "supabase/support", f + ".verify.sql")) && fs.existsSync(path.join(REPO, "supabase/support", f + ".rollback.sql")));
  }
}

console.log(`paymentRecovery: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
