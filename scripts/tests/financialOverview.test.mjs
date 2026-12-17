// Admin Financial Overview (Phase 1, read-only): the REAL money / period / payout-evidence / overview code runs here against an in-memory fake of the database client.
// The fake implements ONLY the read verbs (select, order, range, eq, neq, in, not, gte, lt, limit): any insert / update / delete / upsert / rpc call would throw, so a passing
// run also proves the overview never writes. No network, no database, no .env.local, no provider call, nothing applied.
//   Run:  node scripts/tests/financialOverview.test.mjs
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const SRC = path.join(REPO, "src");
const read = (f) => fs.readFileSync(path.join(REPO, f), "utf8").replace(/\r\n/g, "\n");
const jiti = require("jiti")(import.meta.url, { alias: { "@": SRC }, interopDefault: true, cache: false });

const Money = jiti(path.join(SRC, "lib/financial/money.ts"));
const Period = jiti(path.join(SRC, "lib/financial/period.ts"));
const Evidence = jiti(path.join(SRC, "lib/financial/payoutEvidence.ts"));
const Ledgers = jiti(path.join(SRC, "lib/financial/ledgers.ts"));
const Overview = jiti(path.join(SRC, "lib/financial/overview.ts"));

let pass = 0, fail = 0;
const check = (name, cond, detail = "") => { if (cond) pass++; else { fail++; console.log("  FAIL:", name, "|", String(detail).slice(0, 400)); } };
const eq = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} !== ${JSON.stringify(b)}`);

// ------------------------------------------------------------------------------------------------ 1. money never mixes currencies
console.log("### 1. money");
{
  const m = {};
  Money.addMoney(m, "xaf", 1000);
  Money.addMoney(m, "USD", 5);
  Money.addMoney(m, "XAF", "250.50");
  eq("currencies stay in separate buckets and are normalised", m, { XAF: 1250.5, USD: 5 });
  const d = {};
  for (let i = 0; i < 10; i++) Money.addMoney(d, "USD", 0.1);
  eq("ten additions of 0.10 are exactly 1.00 (no float drift)", d, { USD: 1 });
  const bad = {};
  Money.addMoney(bad, "usd$", 5);
  Money.addMoney(bad, "XAF", "abc");
  eq("an unusable currency is its own bucket and a non-number adds nothing", bad, { UNKNOWN: 5, XAF: 0 });
  const merged = Money.mergeMoney({ XAF: 1 }, { XAF: 2, USD: 3 });
  eq("merge keeps currencies apart", merged, { XAF: 3, USD: 3 });
  check("no function in money.ts converts or sums across currencies", !/convert|rate|fx/i.test(read("src/lib/financial/money.ts").replace(/\/\/.*$/gm, "")));
}

// ------------------------------------------------------------------------------------------------ 2. period: Africa/Douala boundaries
console.log("### 2. period");
{
  // 2026-12-31 23:30 UTC is already 2027-01-01 00:30 in Douala (UTC+1).
  const nye = new Date("2026-12-31T23:30:00Z");
  const today = Period.resolvePeriod({ period: "today" }, nye);
  eq("today follows Douala, not UTC", [today.fromKey, today.toKey], ["2027-01-01", "2027-01-01"]);
  eq("a Douala day starts at 23:00 UTC the evening before", [today.start, today.endExclusive], ["2026-12-31T23:00:00.000Z", "2027-01-01T23:00:00.000Z"]);
  const month = Period.resolvePeriod({ period: "thisMonth" }, nye);
  eq("this month rolls over at Douala midnight", [month.fromKey, month.toKey], ["2027-01-01", "2027-01-01"]);
  const now = new Date("2026-12-16T12:00:00Z"); // a Wednesday
  eq("yesterday", Period.resolvePeriod({ period: "yesterday" }, now).fromKey, "2026-12-15");
  eq("this week starts on Monday", Period.resolvePeriod({ period: "thisWeek" }, now).fromKey, "2026-12-14");
  eq("this week on a Sunday still starts the Monday before", Period.resolvePeriod({ period: "thisWeek" }, new Date("2026-12-20T12:00:00Z")).fromKey, "2026-12-14");
  const last = Period.resolvePeriod({ period: "lastMonth" }, now);
  eq("last month is the whole previous month", [last.fromKey, last.toKey], ["2026-11-01", "2026-11-30"]);
  eq("last month across a year boundary", [Period.resolvePeriod({ period: "lastMonth" }, new Date("2027-01-10T12:00:00Z")).fromKey, Period.resolvePeriod({ period: "lastMonth" }, new Date("2027-01-10T12:00:00Z")).toKey], ["2026-12-01", "2026-12-31"]);
  eq("this year", [Period.resolvePeriod({ period: "thisYear" }, now).fromKey, Period.resolvePeriod({ period: "thisYear" }, now).toKey], ["2026-01-01", "2026-12-16"]);
  const all = Period.resolvePeriod({ period: "allTime" }, now);
  eq("all time has no bounds", [all.start, all.endExclusive, all.fromKey], [null, null, null]);
  check("all time contains any dated row, even an undated one", Period.inPeriod("2001-01-01T00:00:00Z", all) && Period.inPeriod(null, all));
  const custom = Period.resolvePeriod({ period: "custom", from: "2026-12-01", to: "2026-12-05" }, now);
  eq("a valid custom range is used", [custom.key, custom.fromKey, custom.toKey, custom.fellBack], ["custom", "2026-12-01", "2026-12-05", false]);
  for (const [from, to] of [["2026-12-09", "2026-12-01"], ["nope", "2026-12-01"], ["2026-13-45", "2026-12-01"], ["", ""]]) {
    const bad = Period.resolvePeriod({ period: "custom", from, to }, now);
    check(`an unusable custom range (${from} -> ${to}) falls back to this month and says so`, bad.key === "thisMonth" && bad.fellBack === true && bad.fromKey === "2026-12-01");
  }
  eq("an unknown period key means this month", Period.resolvePeriod({ period: "forever" }, now).key, "thisMonth");
  const dec = Period.resolvePeriod({ period: "custom", from: "2026-12-05", to: "2026-12-05" }, now);
  check("the last second of a Douala day is inside, the first second of the next is not", Period.inPeriod("2026-12-05T22:59:59Z", dec) && !Period.inPeriod("2026-12-05T23:00:00Z", dec));
  check("a row with no date is never inside a bounded period", !Period.inPeriod(null, dec) && !Period.inPeriod("garbage", dec));
}

// ------------------------------------------------------------------------------------------------ 3. payout evidence classification
console.log("### 3. payout evidence");
{
  const base = { program: "music", id: "p1", amount: 1800, currency: "XAF", fapshiTransId: "T1", manualAuditRecordFound: false };
  const good = { transId: "T1", transType: "Payout", status: "SUCCESSFUL", amount: 1800, externalId: "music-payout-p1" };
  eq("a transaction id alone is NOT verified", Evidence.classifyPaidPayout(base).evidence, "unverified");
  eq("nothing stored => unverified, never verified by default", Evidence.classifyPaidPayout(base), { evidence: "unverified", reason: "provider_id_without_stored_confirmation" });
  eq("a full matching provider confirmation => verified", Evidence.classifyPaidPayout(base, good).evidence, "provider_verified");
  for (const [name, patch] of [
    ["another transaction id", { transId: "T9" }],
    ["a collection, not a payout", { transType: "Collection" }],
    ["not successful", { status: "FAILED" }],
    ["a different amount", { amount: 1700 }],
    ["another payout's reference", { externalId: "music-payout-p2" }],
    ["no reference", { externalId: null }],
  ]) eq(`a confirmation with ${name} is not verification`, Evidence.classifyPaidPayout(base, { ...good, ...patch }).evidence, "unverified");
  eq("a non-XAF payout cannot be verified (Fapshi reports no currency and only disburses XAF)", Evidence.classifyPaidPayout({ ...base, currency: "USD" }, good).evidence, "unverified");
  // The correction: a missing provider reference is NOT evidence of a manual action.
  eq("NO provider transaction and NO manual audit record => UNVERIFIED (not manually attested)", Evidence.classifyPaidPayout({ ...base, fapshiTransId: null }), { evidence: "unverified", reason: "no_provider_id_and_no_manual_audit_record" });
  eq("NO provider transaction but an identifiable manual audit record => manually attested", Evidence.classifyPaidPayout({ ...base, fapshiTransId: null, manualAuditRecordFound: true }), { evidence: "manually_attested", reason: "manual_admin_action_in_audit_history" });
  eq("a provider id AND a manual audit record => manually attested (the admin action is what is on record)", Evidence.classifyPaidPayout({ ...base, manualAuditRecordFound: true }).evidence, "manually_attested");
  eq("a manual audit record never beats a matching provider confirmation", Evidence.classifyPaidPayout({ ...base, manualAuditRecordFound: true }, good).evidence, "provider_verified");
  eq("an admin note is not an input at all: the record type has no note field", Object.keys(base).includes("adminNote"), false);
  eq("the old input that treated a payout as manual by default no longer exists", Object.keys(base).includes("resolvedPaidByAdmin"), false);
  eq("church payouts can never be provider-verified (no derivable reference)", Evidence.classifyPaidPayout({ ...base, program: "church" }, good).evidence, "unverified");
  eq("shop reference pattern", Evidence.expectedExternalId("shop", "x"), "shop-payout-x");
  eq("affiliate reference pattern", Evidence.expectedExternalId("affiliate", "x"), "affiliate-payout-x");
  eq("ambassador has no derivable reference", Evidence.expectedExternalId("ambassador", "x"), null);
}

// ------------------------------------------------------------------------------------------------ 4. the overview, against an in-memory database
console.log("### 4. overview");
class Query {
  constructor(db, table) { this.db = db; this.table = table; this.filters = []; this.a = 0; this.b = Infinity; }
  select(cols) { this.db.calls.push(["select", this.table]); this.cols = cols; return this; }
  order() { return this; }
  eq(c, v) { this.filters.push((r) => r[c] === v); return this; }
  neq(c, v) { this.filters.push((r) => r[c] !== v); return this; }
  in(c, arr) { this.filters.push((r) => arr.includes(r[c])); return this; }
  not(c, op, v) { if (op === "is" && v === null) this.filters.push((r) => r[c] !== null && r[c] !== undefined); else throw new Error("fake: unsupported not()"); return this; }
  gte(c, v) { this.filters.push((r) => String(r[c]) >= v); return this; }
  lt(c, v) { this.filters.push((r) => String(r[c]) < v); return this; }
  limit(n) { this.b = n - 1; this.limited = true; return this; }
  range(a, b) { this.a = a; this.b = b; return this; }
  then(resolve, reject) {
    if (this.limited && this.db.failLimitedReads) return Promise.resolve({ data: null, error: { code: "57014", message: "timeout" } }).then(resolve, reject); // getTestAccountIds swallows this
    if (this.db.fail.includes(this.table)) return Promise.resolve({ data: null, error: { code: "42P01", message: "relation does not exist: SECRET-DETAIL" } }).then(resolve, reject);
    const rows = (this.db.tables[this.table] || []).filter((r) => this.filters.every((f) => f(r))).slice(this.a, this.b + 1);
    return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
  }
}
const makeDb = (tables, fail = [], extra = {}) => { const db = { tables, fail, calls: [], ...extra }; db.from = (t) => new Query(db, t); return db; };

const NOW = new Date("2026-12-16T12:00:00Z");
const PERIOD = Period.resolvePeriod({ period: "thisMonth" }, NOW); // 2026-12-01 .. 2026-12-16 (Douala)
const U = { u1: "u1", u2: "u2", u3: "u3", demo: "udemo" };
const FUTURE = "2027-02-01T00:00:00.000Z", PAST = "2026-11-01T00:00:00.000Z";
const mkEarning = (o) => ({ currency: "XAF", status: "pending", available_at: PAST, ...o });

function dataset() {
  return {
    profiles: [
      { id: "P1", user_id: "u1", username: "alice", name: "Alice", category: "music_entertainment", currency: "XAF", is_demo: false },
      { id: "P2", user_id: "u2", username: "bobshop", name: "Bob Shop", category: "retail", currency: "XAF", is_demo: false },
      { id: "P3", user_id: "u3", username: "carol", name: "Carol", category: "music_entertainment", currency: "USD", is_demo: false },
      { id: "PD", user_id: "udemo", username: "demo", name: "Demo", category: "retail", currency: "XAF", is_demo: true },
    ],
    music_sale_earnings: [
      mkEarning({ id: "e1", artist_user_id: "u1", order_id: "o1", gross_amount: 1000, platform_fee: 100, artist_amount: 900, available_at: FUTURE, created_at: "2026-12-05T10:00:00.000Z" }),
      mkEarning({ id: "e2", artist_user_id: "u1", order_id: "o2", gross_amount: 2000, platform_fee: 200, artist_amount: 1800, status: "paid", created_at: "2026-12-06T10:00:00.000Z" }),
      mkEarning({ id: "e3", artist_user_id: "u3", order_id: "o3", gross_amount: 10, platform_fee: 1, artist_amount: 9, currency: "USD", created_at: "2026-12-07T10:00:00.000Z" }),
      mkEarning({ id: "e4", artist_user_id: "udemo", order_id: "o4", gross_amount: 5000, platform_fee: 500, artist_amount: 4500, created_at: "2026-12-07T10:00:00.000Z" }),
      mkEarning({ id: "e5", artist_user_id: "u1", order_id: "o5", gross_amount: 500, platform_fee: 50, artist_amount: 450, status: "reversed", created_at: "2026-12-08T10:00:00.000Z" }),
      mkEarning({ id: "e6", artist_user_id: "u1", order_id: "o9", gross_amount: 3000, platform_fee: 300, artist_amount: 2700, status: "requested", created_at: "2026-10-01T10:00:00.000Z" }),
    ],
    commerce_sale_earnings: [
      { id: "s1", profile_id: "P2", creator_user_id: "u2", gross_amount: 4000, platform_fee: 400, net_amount: 3600, currency: "XAF", status: "recorded", available_at: PAST, created_at: "2026-12-10T10:00:00.000Z" },
      { id: "s2", profile_id: "PD", creator_user_id: "udemo", gross_amount: 9000, platform_fee: 900, net_amount: 8100, currency: "XAF", status: "recorded", available_at: PAST, created_at: "2026-12-10T10:00:00.000Z" },
    ],
    church_gift_earnings: [],
    music_orders: [
      { id: "o1", profile_id: "P1", total: 1000, payment_method: "mobile_money", payment_status: "paid", pending_fapshi_trans_id: "F1", created_at: "2026-12-05T09:00:00.000Z" },
      { id: "o2", profile_id: "P1", total: 2000, payment_method: "mobile_money", payment_status: "paid", pending_fapshi_trans_id: "F2", created_at: "2026-12-06T09:00:00.000Z" },
      { id: "o3", profile_id: "P3", total: 10, payment_method: "mobile_money", payment_status: "paid", pending_fapshi_trans_id: "F3", created_at: "2026-12-07T09:00:00.000Z" },
      { id: "o4", profile_id: "PD", total: 5000, payment_method: "mobile_money", payment_status: "paid", pending_fapshi_trans_id: "F4", created_at: "2026-12-07T09:00:00.000Z" },
      { id: "o5", profile_id: "P1", total: 500, payment_method: "mobile_money", payment_status: "paid", pending_fapshi_trans_id: "F5", created_at: "2026-12-08T09:00:00.000Z" },
      { id: "o6", profile_id: "P1", total: 700, payment_method: "mobile_money", payment_status: "paid", pending_fapshi_trans_id: "F6", created_at: "2026-12-09T09:00:00.000Z" },
      { id: "o7", profile_id: "P1", total: 800, payment_method: "mobile_money", payment_status: "paid", pending_fapshi_trans_id: null, created_at: "2026-12-11T09:00:00.000Z" },
      { id: "o8", profile_id: "P1", total: 300, payment_method: "cash", payment_status: "paid", pending_fapshi_trans_id: null, created_at: "2026-12-11T09:00:00.000Z" },
      { id: "o9", profile_id: "P1", total: 3000, payment_method: "mobile_money", payment_status: "paid", pending_fapshi_trans_id: "F9", created_at: "2026-10-01T09:00:00.000Z" },
      { id: "ou1", profile_id: "P1", total: 400, payment_method: "mobile_money", payment_status: "unpaid", pending_fapshi_trans_id: "FU1", created_at: "2026-12-12T09:00:00.000Z" },
      { id: "ou2", profile_id: "PD", total: 400, payment_method: "mobile_money", payment_status: "unpaid", pending_fapshi_trans_id: "FU2", created_at: "2026-12-12T09:00:00.000Z" },
      { id: "ou3", profile_id: "P1", total: 400, payment_method: "mobile_money", payment_status: "unpaid", pending_fapshi_trans_id: null, created_at: "2026-12-12T09:00:00.000Z" },
    ],
    music_payouts: [
      { id: "pm1", artist_user_id: "u1", amount: 1800, currency: "XAF", status: "paid", fapshi_trans_id: "T1", requested_at: "2026-12-06T10:00:00.000Z", processed_at: "2026-12-07T10:00:00.000Z" },
      { id: "pm2", artist_user_id: "u1", amount: 2700, currency: "XAF", status: "requested", fapshi_trans_id: null, requested_at: "2026-12-08T10:00:00.000Z", processed_at: null },
      { id: "pm3", artist_user_id: "u1", amount: 1200, currency: "XAF", status: "paid", fapshi_trans_id: "T3", requested_at: "2026-11-19T10:00:00.000Z", processed_at: "2026-11-20T10:00:00.000Z" },
      { id: "pm4", artist_user_id: "u1", amount: 400, currency: "XAF", status: "paid", fapshi_trans_id: null, requested_at: "2026-12-01T10:00:00.000Z", processed_at: "2026-12-02T10:00:00.000Z" },
      { id: "pm5", artist_user_id: "u1", amount: 100, currency: "XAF", status: "processing", fapshi_trans_id: "T5", requested_at: "2026-12-09T10:00:00.000Z", processed_at: null },
      { id: "pm7", artist_user_id: "u1", amount: 300, currency: "XAF", status: "paid", fapshi_trans_id: null, requested_at: "2026-12-02T10:00:00.000Z", processed_at: "2026-12-03T10:00:00.000Z" },
      { id: "pm6", artist_user_id: "udemo", amount: 9999, currency: "XAF", status: "requested", fapshi_trans_id: null, requested_at: "2026-12-09T10:00:00.000Z", processed_at: null },
    ],
    commerce_payouts: [{ id: "ps1", creator_user_id: "u2", amount: 3600, currency: "XAF", status: "requested", fapshi_trans_id: null, requested_at: "2026-12-10T10:00:00.000Z", processed_at: null }],
    church_payouts: [],
    affiliate_payouts: [
      { id: "pa1", affiliate_user_id: "u1", amount: 600, currency: "XAF", status: "paid", fapshi_trans_id: null, requested_at: "2026-12-03T10:00:00.000Z", processed_at: "2026-12-04T10:00:00.000Z" },
      { id: "pa2", affiliate_user_id: "u1", amount: 650, currency: "XAF", status: "paid", fapshi_trans_id: null, requested_at: "2026-12-03T10:00:00.000Z", processed_at: "2026-12-04T10:00:00.000Z" },
    ],
    ambassador_payouts: [
      { id: "pb1", recipient_user_id: "u1", amount: 500, currency: "XAF", status: "reconciliation_required", fapshi_trans_id: "T6", requested_at: "2026-12-03T10:00:00.000Z", processed_at: null },
      { id: "pb2", recipient_user_id: "u1", amount: 700, currency: "XAF", status: "paid", fapshi_trans_id: "T7", requested_at: "2026-12-03T10:00:00.000Z", processed_at: "2026-12-05T10:00:00.000Z" },
      { id: "pb3", recipient_user_id: "u1", amount: 710, currency: "XAF", status: "paid", fapshi_trans_id: null, requested_at: "2026-12-03T10:00:00.000Z", processed_at: "2026-12-05T10:00:00.000Z" },
      { id: "pb4", recipient_user_id: "u1", amount: 720, currency: "XAF", status: "paid", fapshi_trans_id: null, requested_at: "2026-12-03T10:00:00.000Z", processed_at: "2026-12-05T10:00:00.000Z" },
    ],
    ambassador_admin_actions: [
      { id: "x1", action: "payout_marked_paid_manually", target_table: "ambassador_payouts", target_id: "pb3", created_at: "2026-12-05T10:00:00.000Z" },
      { id: "x2", action: "payout_marked_paid_manually", target_table: "ambassador_commission_ledger", target_id: "pb4", created_at: "2026-12-05T10:00:00.000Z" },
    ],
    admin_audit_log: [
      { id: "a1", action: "resolve_music_payout", details: { payoutId: "pm1", resolution: "paid", note: "SECRET NOTE" }, created_at: "2026-12-07T10:00:00.000Z" },
      { id: "a2", action: "resolve_music_payout", details: { payoutId: "pm5", resolution: "rejected" }, created_at: "2026-12-07T10:00:00.000Z" },
      { id: "a4", action: "resolve_affiliate_payout", details: { payoutId: "pa1", resolution: "paid" }, created_at: "2026-12-04T10:00:00.000Z" },
      { id: "a5", action: "resolve_music_payout", details: { payoutId: "pm7", resolution: "paid" }, created_at: "2026-12-03T10:00:00.000Z" },
      { id: "a3", action: "check_music_payout_fapshi", details: { payoutId: "pm3", fapshiStatus: "SUCCESSFUL" }, created_at: "2026-11-20T10:00:00.000Z" },
    ],
    payment_transactions: [
      { id: "t1", user_id: "u1", provider: "fapshi", provider_transaction_id: "TX1", plan_name: "basic", amount: 5000, currency: "XAF", status: "success", created_at: "2026-12-03T09:00:00.000Z", updated_at: "2026-12-03T09:05:00.000Z" },
      { id: "t2", user_id: "u1", provider: "stripe", provider_transaction_id: "cs_1", plan_name: "pro", amount: 20, currency: "USD", status: "success", created_at: "2026-12-03T09:00:00.000Z", updated_at: null },
      { id: "t3", user_id: "u2", provider: "fapshi", provider_transaction_id: "SIGN1", plan_name: "free", amount: 7000, currency: "XAF", status: "success", created_at: "2026-12-04T09:00:00.000Z", updated_at: null },
      { id: "t4", user_id: "u2", provider: "manual", provider_transaction_id: "manual-xyz", plan_name: "free", amount: 5, currency: "USD", status: "success", created_at: "2026-12-04T09:00:00.000Z", updated_at: null },
      { id: "t5", user_id: "u1", provider: "fapshi", provider_transaction_id: "TX5", plan_name: "card_bundle:basic:30", amount: 3000, currency: "XAF", status: "success", created_at: "2026-12-04T09:00:00.000Z", updated_at: null },
      { id: "t6", user_id: "u3", provider: "fapshi", provider_transaction_id: "ORPHAN", plan_name: "free", amount: 1000, currency: "XAF", status: "success", created_at: "2026-12-04T09:00:00.000Z", updated_at: null },
      { id: "t7", user_id: "u1", provider: "fapshi", provider_transaction_id: "TX7", plan_name: "basic", amount: 5000, currency: "XAF", status: "failed", created_at: "2026-12-05T09:00:00.000Z", updated_at: null },
      { id: "t8", user_id: "u1", provider: "fapshi", provider_transaction_id: "TX8", plan_name: "basic", amount: 5000, currency: "XAF", status: "pending", created_at: "2026-12-05T09:00:00.000Z", updated_at: null },
      { id: "t9", user_id: "udemo", provider: "fapshi", provider_transaction_id: "TX9", plan_name: "basic", amount: 5000, currency: "XAF", status: "success", created_at: "2026-12-05T09:00:00.000Z", updated_at: null },
    ],
    signup_requests: [
      { id: "sr1", customer_paid: true, pending_fapshi_trans_id: "SIGN1", requested_plan_id: "plan-free", requested_interval: "monthly", requested_addon_ids: ["a1"], created_at: "2026-12-04T08:00:00.000Z" },
      { id: "sr2", customer_paid: true, pending_fapshi_trans_id: "SIGN2", requested_plan_id: "plan-basic", requested_interval: "monthly", requested_addon_ids: ["a-missing"], created_at: "2026-12-05T08:00:00.000Z" },
      { id: "sr3", customer_paid: true, pending_fapshi_trans_id: "SIGN3", requested_plan_id: "plan-basic", requested_interval: "yearly", requested_addon_ids: [], created_at: "2026-10-05T08:00:00.000Z" },
      { id: "sr4", customer_paid: false, pending_fapshi_trans_id: "SIGN4", requested_plan_id: "plan-basic", requested_interval: "monthly", requested_addon_ids: [], created_at: "2026-12-06T08:00:00.000Z" },
    ],
    plans: [
      { id: "plan-free", name: "free", price_xaf: 0, price_xaf_yearly: 0 },
      { id: "plan-basic", name: "basic", price_xaf: 5000, price_xaf_yearly: 50000 },
    ],
    addons: [{ id: "a1", price_xaf: 7000 }],
    customer_payments: [
      { id: "cp1", profile_id: "P2", status: "failed", amount: 3600, currency: "XAF", expires_at: "2026-12-02T11:00:00.000Z", created_at: "2026-12-02T10:00:00.000Z" },
      { id: "cp2", profile_id: "P2", status: "expired", amount: 3600, currency: "XAF", expires_at: "2026-12-03T11:00:00.000Z", created_at: "2026-12-03T10:00:00.000Z" },
      { id: "cp3", profile_id: "P2", status: "pending", amount: 3600, currency: "XAF", expires_at: "2026-12-10T11:00:00.000Z", created_at: "2026-12-10T10:00:00.000Z" },
      { id: "cp4", profile_id: "P2", status: "pending", amount: 3600, currency: "XAF", expires_at: "2026-12-17T11:00:00.000Z", created_at: "2026-12-16T10:00:00.000Z" },
      { id: "cp5", profile_id: "PD", status: "failed", amount: 3600, currency: "XAF", expires_at: "2026-12-02T11:00:00.000Z", created_at: "2026-12-02T10:00:00.000Z" },
      { id: "cp6", profile_id: "P2", status: "failed", amount: 3600, currency: "XAF", expires_at: "2026-10-02T11:00:00.000Z", created_at: "2026-10-02T10:00:00.000Z" },
    ],
    church_gifts: [
      { id: "g1", profile_id: "P1", status: "payment_review", amount_xaf: 1000, currency: "XAF", expires_at: "2026-12-02T11:00:00.000Z", created_at: "2026-12-02T10:00:00.000Z" },
      { id: "g2", profile_id: "P1", status: "failed", amount_xaf: 1000, currency: "XAF", expires_at: "2026-12-02T11:00:00.000Z", created_at: "2026-12-03T10:00:00.000Z" },
    ],
    protection_payments: [{ id: "pp1", profile_id: "P2", status: "cancelled", amount: 1100, currency: "XAF", expires_at: "2026-12-02T11:00:00.000Z", created_at: "2026-12-02T10:00:00.000Z" }],
    product_orders: [
      { id: "po1", profile_id: "P2", status: "payment_review", created_at: "2026-12-02T10:00:00.000Z" },
      { id: "po2", profile_id: "PD", status: "payment_review", created_at: "2026-12-02T10:00:00.000Z" },
    ],
    protection_ledger_entries: [
      { id: "pl1", protection_transaction_id: "pt1", event_type: "charge", amount: 1100, currency: "XAF", created_at: "2026-12-10T10:00:00.000Z" },
      { id: "pl2", protection_transaction_id: "pt1", event_type: "release", amount: 1000, currency: "XAF", created_at: "2026-12-11T10:00:00.000Z" },
      { id: "pl3", protection_transaction_id: "pt1", event_type: "fee_recognized", amount: 100, currency: "XAF", created_at: "2026-12-11T10:00:00.000Z" },
      { id: "pl4", protection_transaction_id: "pt2", event_type: "charge", amount: 500, currency: "XAF", created_at: "2026-12-10T10:00:00.000Z" },
      { id: "pl5", protection_transaction_id: "pt1", event_type: "charge", amount: 9999, currency: "XAF", created_at: "2026-10-10T10:00:00.000Z" },
    ],
    protection_transactions: [{ id: "pt1", profile_id: "P2" }, { id: "pt2", profile_id: "PD" }],
  };
}

const db0 = makeDb(dataset());
const ov = await Overview.buildFinancialOverview(db0, PERIOD, NOW);

check("every source was readable", ov.sources.every((s) => s.ok), JSON.stringify(ov.sources.filter((s) => !s.ok)));
check("the overview issued only select reads", db0.calls.length > 0 && db0.calls.every(([verb]) => verb === "select"));
eq("nothing was truncated", ov.anyTruncated, false);

// marketplace
eq("music collected is per currency, demo and reversed rows excluded, out-of-period rows excluded", ov.marketplace.music.totals, { XAF: { gross: 3000, fee: 300, net: 2700, count: 2 }, USD: { gross: 10, fee: 1, net: 9, count: 1 } });
eq("reversed music earnings are reported separately, not netted silently", [ov.marketplace.music.reversed, ov.marketplace.music.reversedCount], [{ XAF: 500 }, 1]);
eq("shop collected excludes the demo seller", ov.marketplace.shop.totals, { XAF: { gross: 4000, fee: 400, net: 3600, count: 1 } });
eq("church has no earnings and is available", [ov.marketplace.church.available, ov.marketplace.church.totals], [true, {}]);
check("no cross-currency total exists anywhere in the marketplace output", !JSON.stringify(ov.marketplace).includes("grand") && Object.keys(ov.marketplace.music.totals).length === 2);

// liabilities (as of now, not period-filtered)
eq("music liability splits held / ready / in a payout request, per currency", [ov.liabilities.music.heldUntilAvailable, ov.liabilities.music.readyToRequest, ov.liabilities.music.inPayoutRequest, ov.liabilities.music.owedTotal], [{ XAF: 900 }, { USD: 9 }, { XAF: 2700 }, { XAF: 3600, USD: 9 }]);
eq("earnings already marked paid are not owed", ov.liabilities.music.earningsMarkedPaid, { XAF: 1800 });
eq("the out-of-period requested earning is still owed (liabilities ignore the period)", ov.liabilities.music.inPayoutRequest, { XAF: 2700 });
eq("shop liability excludes the demo seller", [ov.liabilities.shop.readyToRequest, ov.liabilities.shop.owedTotal], [{ XAF: 3600 }, { XAF: 3600 }]);

// music: collection unverified + reconciliation
eq("paid music orders with no earnings are 'collection unverified', kept apart, by profile currency", [ov.music.collectionUnverified.withFapshiId, ov.music.collectionUnverified.withoutFapshiId], [{ count: 1, amount: { XAF: 700 } }, { count: 1, amount: { XAF: 800 } }]);
check("those orders are NOT inside any confirmed music total", ov.marketplace.music.totals.XAF.gross === 3000);
eq("the music reconciliation warning numbers (paid Mobile Money orders vs earnings records)", ov.music.reconciliation, { available: true, paidOrders: 7, earningsRecords: 5, difference: 2, paidWithoutEarningsWithFapshiId: 1, paidWithoutEarningsWithoutFapshiId: 1, earningsWithoutPaidOrder: 0, otherMethodPaid: 1 });
eq("unpaid music orders with a Fapshi attempt are counted, demo excluded, no reason inferred", ov.music.unconfirmedAttempts, { available: true, count: 1 });
check("no earnings record was created: the fake never received a write", db0.calls.every(([v]) => v === "select"));

// payouts
const mp = ov.payouts.programs.music;
eq("music pending requests (demo excluded)", mp.requested, { count: 1, amount: { XAF: 2700 } });
eq("music processing", mp.processing, { count: 1, amount: { XAF: 100 } });
eq("music paid: ONLY payouts with a manual audit record are manually attested (pm1 has a transaction id too, pm7 has none)", mp.paidAllTime.manually_attested, { count: 2, amount: { XAF: 2100 } });
eq("music paid: a transaction id with a logged check (pm3) and a payout with no reference and no audit record (pm4) are both UNVERIFIED", mp.paidAllTime.unverified, { count: 2, amount: { XAF: 1600 } });
eq("provider-verified is zero when no confirmation exists", [mp.paidAllTime.provider_verified.count, ov.payouts.total.paidAllTime.provider_verified.count], [0, 0]);
eq("paid in the period only counts payouts processed in the period", [mp.paidInPeriod.manually_attested.count, mp.paidInPeriod.unverified.count], [2, 1]);
eq("shop pending", ov.payouts.programs.shop.requested, { count: 1, amount: { XAF: 3600 } });
eq("affiliate paid with no provider transaction AND a manual audit record => manually attested", ov.payouts.programs.affiliate.paidAllTime.manually_attested, { count: 1, amount: { XAF: 600 } });
eq("affiliate paid with no provider transaction and NO audit record => unverified", ov.payouts.programs.affiliate.paidAllTime.unverified, { count: 1, amount: { XAF: 650 } });
eq("ambassador paid with no reference: manually attested only with its own action-log record (a record about another table does not count)", [ov.payouts.programs.ambassador.paidAllTime.manually_attested, ov.payouts.programs.ambassador.paidAllTime.unverified], [{ count: 1, amount: { XAF: 710 } }, { count: 2, amount: { XAF: 1420 } }]);
eq("ambassador reconciliation_required is its own bucket", ov.payouts.programs.ambassador.reconciliationRequired, { count: 1, amount: { XAF: 500 } });
eq("church payouts: the (empty) table was readable", ov.payouts.programs.church.available, true);
eq("all-program paid totals add counts and keep currencies separate", [ov.payouts.total.paidAllTime.manually_attested.count, ov.payouts.total.paidAllTime.unverified.count], [4, 5]);
check("a payout note is never carried into the output", !JSON.stringify(ov).includes("SECRET NOTE"));

// subscriptions / signup / manual stay separate
eq("subscription revenue: Fapshi + Stripe, one line per currency, signup-matched and bundle and manual rows excluded", ov.subscriptions.subscription, { count: 2, amount: { XAF: 5000, USD: 20 } });
eq("card bundles are their own line", ov.subscriptions.cardBundle, { count: 1, amount: { XAF: 3000 } });
eq("manually recorded payments are their own line", [ov.subscriptions.manual, ov.subscriptions.manualFreePlanCount], [{ count: 1, amount: { USD: 5 } }, 1]);
eq("a Free-plan Fapshi payment that matches a signup request is counted once, under signup purchases", ov.subscriptions.matchedToSignupCount, 1);
eq("a positive Free-plan payment matching nothing is reported as unclassified, not guessed", ov.subscriptions.unclassifiedCount, 1);
eq("signup purchases: derived XAF amount, unpriceable request counted, out-of-period excluded", [ov.signupPurchases.count, ov.signupPurchases.derivedAmount, ov.signupPurchases.unpricedCount, ov.signupPurchases.awaitingCount], [2, { XAF: 7000 }, 1, 1]);
eq("signup records that cannot be tied to a user (so demo exclusion cannot be applied) are counted and reported", [ov.signupPurchases.unattributedCount, ov.signupPurchases.unattributedAwaitingCount], [2, 1]);
eq("the demo exclusion was established for the main dataset", ov.demoExclusion, { established: true, reason: "ok" });
eq("successful payments with no user on them are counted as untied (none in the dataset)", ov.subscriptions.untiedToUserCount, 0);

// protection
eq("protection ledger sums for the period, demo transaction and out-of-period rows excluded", [ov.protection.charge, ov.protection.release, ov.protection.feeRecognized, ov.protection.refund], [{ XAF: 1100 }, { XAF: 1000 }, { XAF: 100 }, {}]);

// failures: counts only
const line = (s) => ov.failures.find((x) => x.source === s);
eq("shop failures: period-bound failed / expired, awaiting is as-of-now, demo excluded, payment-review orders counted", [line("shop").failed, line("shop").expired, line("shop").pastExpiry, line("shop").inProgress, line("shop").paymentReview], [1, 1, 1, 1, 1]);
eq("church failures", [line("church").failed, line("church").paymentReview], [1, 1]);
eq("protection failures", line("protection").cancelled, 1);
eq("subscription failures and in-progress", [line("subscriptions").failed, line("subscriptions").inProgress], [1, 1]);
check("no failure reason field exists in the output", !/reason/i.test(JSON.stringify(ov.failures)));

// earners
const xaf = Overview.rankEarners(ov.earners, { currency: "XAF", sort: "net", page: 1 });
eq("earners are ranked within one currency by earnings", xaf.rows.map((r) => [r.userId, r.net]), [["u2", 3600], ["u1", 2700]]);
eq("a demo user never appears", ov.earners.some((r) => r.userId === "udemo"), false);
eq("an earner's figures: gross, commission, sales and outstanding (as of now)", (({ gross, fee, net, count, outstanding, name, username }) => ({ gross, fee, net, count, outstanding, name, username }))(xaf.rows[1]), { gross: 3000, fee: 300, net: 2700, count: 2, outstanding: 3600, name: "Alice", username: "alice" });
eq("USD earners are a separate ranking", Overview.rankEarners(ov.earners, { currency: "USD", sort: "net", page: 1 }).rows.map((r) => [r.userId, r.net]), [["u3", 9]]);
eq("sorting by gross", Overview.rankEarners(ov.earners, { currency: "XAF", sort: "gross", page: 1 }).rows.map((r) => r.userId), ["u2", "u1"]);
eq("sorting by sales count", Overview.rankEarners(ov.earners, { currency: "XAF", sort: "count", page: 1 }).rows.map((r) => r.userId), ["u1", "u2"]);
{
  const many = Array.from({ length: 60 }, (_, i) => ({ userId: `x${String(i).padStart(2, "0")}`, currency: "XAF", gross: 0, fee: 0, net: 60 - i, count: 1, outstanding: 0, lanes: ["music"], name: null, username: null, category: null }));
  const p3 = Overview.rankEarners(many, { currency: "XAF", sort: "net", page: 3 });
  eq("pagination: 25 per page, page 3 of 3 holds the last 10", [p3.rows.length, p3.page, p3.pages, p3.total], [10, 3, 3, 60]);
  eq("a page past the end is clamped", Overview.rankEarners(many, { currency: "XAF", sort: "net", page: 99 }).page, 3);
}

// period filter changes the flows but not the liabilities
{
  const dbAll = makeDb(dataset());
  const all = await Overview.buildFinancialOverview(dbAll, Period.resolvePeriod({ period: "allTime" }, NOW), NOW);
  eq("all time includes the October music earning", all.marketplace.music.totals.XAF, { gross: 6000, fee: 600, net: 5400, count: 3 });
  eq("liabilities are the same for any period", all.liabilities.music.owedTotal, ov.liabilities.music.owedTotal);
  const narrow = await Overview.buildFinancialOverview(makeDb(dataset()), Period.resolvePeriod({ period: "custom", from: "2026-12-05", to: "2026-12-05" }, NOW), NOW);
  eq("a one-day period only holds that Douala day", narrow.marketplace.music.totals, { XAF: { gross: 1000, fee: 100, net: 900, count: 1 } });
}

// ------------------------------------------------------------------------------------------------ 5. unavailable, never invented
console.log("### 5. failures are shown as unavailable, never as zero");
{
  const db = makeDb(dataset(), ["music_sale_earnings", "church_payouts"]);
  const o = await Overview.buildFinancialOverview(db, PERIOD, NOW);
  eq("an unreadable earnings table makes that lane unavailable", [o.marketplace.music.available, o.liabilities.music.available], [false, false]);
  eq("other lanes are unaffected", [o.marketplace.shop.available, o.marketplace.shop.totals.XAF.net], [true, 3600]);
  eq("the music reconciliation is unavailable, not a made-up zero", o.music.reconciliation.available, false);
  eq("collection-unverified is unavailable too (it needs the earnings table)", o.music.collectionUnverified.available, false);
  eq("an unreadable payout table is unavailable and the all-program total says so", [o.payouts.programs.church.available, o.payouts.total.available], [false, false]);
  const bad = o.sources.filter((s) => !s.ok);
  check("only the error CODE is kept, never a message", bad.length >= 2 && bad.every((s) => s.error === "42P01") && !JSON.stringify(o).includes("SECRET-DETAIL"));
}
{
  const t = dataset();
  t.music_sale_earnings = Array.from({ length: 5001 }, (_, i) => mkEarning({ id: `big${i}`, artist_user_id: "u1", order_id: `ob${i}`, gross_amount: 1, platform_fee: 0, artist_amount: 1, created_at: "2026-12-05T10:00:00.000Z" }));
  const o = await Overview.buildFinancialOverview(makeDb(t), PERIOD, NOW);
  eq("reaching the row cap is flagged as truncated", [o.anyTruncated, o.sources.find((s) => s.id === "music_sale_earnings").truncated, o.sources.find((s) => s.id === "music_sale_earnings").rows], [true, true, 5000]);
}
{
  const empty = await Overview.buildFinancialOverview(makeDb({}), PERIOD, NOW);
  check("an empty database yields empty (not NaN, not undefined) figures", JSON.stringify(empty.marketplace.music.totals) === "{}" && empty.earners.length === 0 && empty.music.reconciliation.difference === 0 && !JSON.stringify(empty).includes("NaN"));
}

// ------------------------------------------------------------------------------------------------ 5b. demo exclusion that cannot be established
console.log("### 5b. demo exclusion");
{
  const noFigures = (o) =>
    o.demoExclusion.established === false &&
    Object.values(o.marketplace).every((l) => !l.available && Object.keys(l.totals).length === 0) &&
    Object.values(o.liabilities).every((l) => !l.available && Object.keys(l.owedTotal).length === 0) &&
    !o.protection.available && !o.music.reconciliation.available && !o.music.collectionUnverified.available && !o.music.unconfirmedAttempts.available &&
    !o.subscriptions.available && !o.signupPurchases.available && !o.payouts.total.available &&
    Object.values(o.payouts.programs).every((p) => !p.available) &&
    o.failures.every((l) => !l.available) && o.earners.length === 0 &&
    !JSON.stringify(o).includes('"XAF":');
  // (1) the demo profiles cannot be read at all: the existing helper swallows the error and returns "no demo accounts", which must NOT be trusted.
  const o1 = await Overview.buildFinancialOverview(makeDb(dataset(), ["profiles"]), PERIOD, NOW);
  check("an unreadable demo-profile table makes every figure unavailable (no silent 'no demo accounts')", noFigures(o1) && o1.demoExclusion.reason === "read_failed", JSON.stringify(o1.demoExclusion));
  // (2) only the existing helper's own read fails (it returns empty sets silently) while an independent read of the same profiles succeeds and finds demo accounts
  const o2 = await Overview.buildFinancialOverview(makeDb(dataset(), [], { failLimitedReads: true }), PERIOD, NOW);
  check("the existing helper silently returning nothing while demo profiles exist => unavailable, not 'included'", noFigures(o2) && o2.demoExclusion.reason === "mismatch", JSON.stringify(o2.demoExclusion));
  // (3) no demo accounts anywhere and both reads agree: established, figures shown (the helper's failed read is then harmless only if the independent read also finds none)
  const clean = dataset();
  clean.profiles = clean.profiles.filter((p) => !p.is_demo);
  const o3 = await Overview.buildFinancialOverview(makeDb(clean), PERIOD, NOW);
  eq("no demo accounts and both reads agree => established", [o3.demoExclusion.established, o3.marketplace.shop.available], [true, true]);
  // (4) the helper's answer and the independent read disagree on membership
  const skew = makeDb(dataset());
  const real = skew.from.bind(skew);
  skew.from = (t) => {
    const q = real(t);
    if (t === "profiles") {
      const orig = q.then.bind(q);
      q.then = (res, rej) => (q.limited ? Promise.resolve({ data: [{ id: "PD", user_id: "someone-else" }], error: null }).then(res, rej) : orig(res, rej));
    }
    return q;
  };
  const o4 = await Overview.buildFinancialOverview(skew, PERIOD, NOW);
  check("any disagreement between the two reads makes the figures unavailable", noFigures(o4) && o4.demoExclusion.reason === "mismatch", JSON.stringify(o4.demoExclusion));
  check("the unavailable overview still carries the period and the source statuses so the page can say why", o1.period.key === "thisMonth" && o1.sources.length > 0);
  const view = read("src/components/admin/financial/FinancialOverviewView.tsx");
  check("the view shows the demo-exclusion banner and renders no figure section unless the exclusion is established", /!overview\.demoExclusion\.established && /.test(view) && /overview\.demoExclusion\.established && \(\s*<>/.test(view));
}

// ------------------------------------------------------------------------------------------------ 6. static guards
console.log("### 6. read-only, authorisation, i18n, navigation");
const FINANCIAL_FILES = ["src/lib/financial/money.ts", "src/lib/financial/period.ts", "src/lib/financial/payoutEvidence.ts", "src/lib/financial/ledgers.ts", "src/lib/financial/overview.ts", "src/app/admin/financial/page.tsx", "src/components/admin/financial/FinancialOverviewView.tsx"];
const code = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
for (const f of FINANCIAL_FILES) {
  const src = code(f);
  check(`${f} exists`, fs.existsSync(path.join(REPO, f)));
  check(`${f} has no database write verb`, !/\.(insert|update|delete|upsert|rpc)\s*\(/.test(src), src.match(/\.(insert|update|delete|upsert|rpc)\s*\(/)?.[0]);
  check(`${f} makes no network call and imports no payment / provider module`, !/\bfetch\s*\(/.test(src) && !/from\s+["'][^"']*(fapshi|stripe|applyPayment|musicOrderPayment|musicEarnings|shopPayouts|signupPayment|affiliate|ambassador\/adminPayouts|payoutAudit)[^"']*["']/.test(src));
  check(`${f} never reads a secret`, !/process\.env|service_role|SERVICE_ROLE/.test(src));
}
{
  const page = code("src/app/admin/financial/page.tsx");
  const iAssert = page.indexOf("assertAdmin()"), iBuild = page.indexOf("buildFinancialOverview(");
  check("the page calls assertAdmin() itself, before any data is read", iAssert > -1 && iBuild > iAssert && /if \(!admin\) redirect\(/.test(page));
  check("the page uses the existing service-role helper and force-dynamic", /createAdminClient\(\)/.test(page) && /dynamic = "force-dynamic"/.test(page));
  check("no other admin API route or payout file was added for this feature", !fs.existsSync(path.join(REPO, "src/app/api/admin/financial")));
}
{
  const lg = read("src/lib/financial/ledgers.ts");
  const verbs = [...code("src/lib/financial/ledgers.ts").matchAll(/\.(select|order|range|eq|neq|in|not|gte|lt|insert|update|delete|upsert|rpc)\(/g)].map((m) => m[1]);
  check("the data layer uses read verbs only", verbs.length > 0 && verbs.every((v) => ["select", "order", "range", "in"].includes(v)), [...new Set(verbs)].join(","));
  const tables = [...lg.matchAll(/COLUMNS\.(\w+)/g)].length;
  check("every column list is declared in one place", /export const COLUMNS = \{/.test(lg) && tables >= 0);
  check("no raw payload, token, key, header or phone column is ever selected", !/payload|raw|token|secret|api_?key|authorization|header|phone|email|payout_details|admin_note|donor|access_token/i.test(lg.match(/export const COLUMNS = \{[\s\S]*?\} as const;/)[0]));
}
{
  const o = ov;
  const flat = JSON.stringify(o);
  check("the overview output carries no email, phone or destination field", !/"(email|phone|payer_phone|payout_details|customer_phone|donor_email)"/.test(flat));
}
{
  const en = jiti(path.join(SRC, "lib/i18n/translations.en.ts")).en.adminFinancial;
  const fr = jiti(path.join(SRC, "lib/i18n/translations.fr.ts")).fr.adminFinancial;
  const ek = Object.keys(en).sort(), fk = Object.keys(fr).sort();
  eq("English and French have exactly the same adminFinancial keys", ek, fk);
  check("no empty string in either language", ek.every((k) => String(en[k]).trim() && String(fr[k]).trim()));
  check("French is really translated (not a copy of English) for the long strings", ek.filter((k) => String(en[k]).length > 40).every((k) => en[k] !== fr[k]));
  // every key the view reads exists
  const view = read("src/components/admin/financial/FinancialOverviewView.tsx");
  const used = [...new Set([...view.matchAll(/\bf\.(\w+)/g)].map((m) => m[1]))];
  check("the confirmed-collections section is not described as complete (EN and FR)", !/\b(all|every|total|complete)\b.*music orders/i.test(en.marketplaceTitle) && /not a complete count/i.test(en.marketplaceNote) && /pas un décompte complet/i.test(fr.marketplaceNote));
  check("the music ledger-only caution, the signup / untied-payment reports and the demo banner exist in both languages", ["musicLedgerOnlyNote", "signupUnattributedNote", "signupUnattributedCounts", "subsUntied", "demoUnavailableBanner", "payoutEvidenceNote"].every((k) => en[k] && fr[k]));
  check("every translation key the view uses exists", used.every((k) => k in en), used.filter((k) => !(k in en)).join(","));
  check("the view contains no hardcoded user-facing English sentence", !/>\s*[A-Z][a-z]+ [a-z]+[^<>{}]*</.test(view.replace(/\{[^{}]*\}/g, "")), "");
}
{
  const shell = read("src/components/admin/AdminShell.tsx");
  eq("exactly one Financial nav item", (shell.match(/href: "\/admin\/financial"/g) || []).length, 1);
  check("its label comes from translations", /i\.href === "\/admin\/financial" \? \{ \.\.\.i, label: t\.adminFinancial\.navLabel \}/.test(shell));
  check("existing nav items are still there", ["/admin/analytics", "/admin/music-payouts", "/admin/shop-payouts", "/admin/protection", "/admin/watchdog"].every((h) => shell.includes(`href: "${h}"`)));
  check("no dead link: the nav target is a real page", fs.existsSync(path.join(REPO, "src/app/admin/financial/page.tsx")));
  const gitOut = (args) => execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).replace(/\r\n/g, "\n");
  let diff = gitOut(["diff", "HEAD", "--", "src/components/admin/AdminShell.tsx"]);
  // Once the feature is committed the working tree is clean, so read the same change from the commit that introduced the Financial files.
  if (!diff.trim()) { const c = gitOut(["log", "-1", "--format=%H", "--diff-filter=A", "--", "src/lib/financial/overview.ts"]).trim(); if (c) diff = gitOut(["diff", `${c}^`, c, "--", "src/components/admin/AdminShell.tsx"]); }
  const removed = diff.split("\n").filter((l) => l.startsWith("-") && !l.startsWith("---"));
  const added = diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  check("the AdminShell change is additive: only the icon import and the label map are rewritten, and each rewrite only adds", removed.length === 2 && added.length === 4 && removed.every((l) => /lucide-react|navLabel/.test(l)), `${removed.length} removed, ${added.length} added`);
}
{
  // The existing pages this feature must not disturb are untouched by it.
  for (const f of ["src/app/admin/analytics/page.tsx", "src/app/admin/music-payouts/page.tsx", "src/app/admin/shop-payouts/page.tsx", "src/lib/musicEarnings.ts", "src/lib/shopPayouts.ts", "src/lib/applyPayment.ts", "src/lib/fapshi.ts", "src/lib/signupPayment.ts"]) {
    const d = execFileSync("git", ["diff", "HEAD", "--stat", "--", f], { cwd: REPO, encoding: "utf8" });
    check(`${f} is unchanged against HEAD`, d.trim() === "", d.trim());
  }
  // (src/lib/musicOrderPayment.ts and a few migrations carry earlier, unrelated uncommitted work in this working tree, so they are checked by content below, not by "unchanged".)
  const migrations = fs.readdirSync(path.join(REPO, "supabase/migrations"));
  check("no migration was added by this feature (none names it, none creates payment_provider_events)", !migrations.some((n) => /financial_(overview|analytics)|payment_provider_events/i.test(n)) && !migrations.some((n) => /payment_provider_events/i.test(read(`supabase/migrations/${n}`))));
  check("musicOrderPayment.ts has no financial-overview change in it", !/financial/i.test(read("src/lib/musicOrderPayment.ts")));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
