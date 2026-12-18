// Payment reliability: the confirmation path for subscription / bundle / association payments (src/lib/applyPayment.ts). OFFLINE: an in-memory fake database, every notification replaced by a counter.
//   * a confirmed payment grants the plan, then claims the transaction once, then notifies once; repeating it changes nothing;
//   * a plan grant that FAILS leaves the transaction pending (recoverable) and a later retry succeeds;
//   * simultaneous confirmations (poll + webhook + sweep) claim the transaction once;
//   * markFailedPayment never downgrades a successful transaction and only touches the matching provider + id;
//   * only the callers that should reach the confirmation path do (no Music / Shop / Protection / Church / signup lane imports it).
//   Run:  node scripts/tests/applyPaymentSafety.test.mjs
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("../../", import.meta.url));
let pass = 0, fail = 0;
const check = (name, cond, detail = "") => { if (cond) pass++; else { fail++; console.log("  FAIL:", name, "|", String(detail).slice(0, 500)); } };
const eq = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
const jiti = require("jiti")(import.meta.url, { alias: { "@": path.join(REPO, "src") }, interopDefault: true });
const L = (p) => jiti(path.join(REPO, "src", p));

const server = L("lib/supabase/server.ts");
const notifications = L("lib/notifications.ts");
const emailProvider = L("lib/email/provider.ts");
const pushSend = L("lib/push/send.ts");
const pushBell = L("lib/push/withBell.ts");
const affiliate = L("lib/push/notifyAffiliateCommission.ts");
const APPLY = L("lib/applyPayment.ts");

const sent = { user: 0, admin: 0, email: 0, push: 0, affiliate: 0 };
notifications.notifyUser = async () => { sent.user++; };
notifications.notifyAdmins = async () => { sent.admin++; };
emailProvider.sendEmail = async () => { sent.email++; return { ok: true }; };
pushSend.sendPushToAdmins = async () => { sent.push++; };
pushBell.sendPushAndBellToAdmins = async () => { sent.push++; };
affiliate.notifyAffiliateCommissionIfAny = async () => { sent.affiliate++; };

const origError = console.error;
function world(o = {}) {
  const db = {
    users: [{ id: "u1", email: "u1@example.test", role: "member", plan_id: o.userPlanId ?? null, plans: o.userPlanName ? { name: o.userPlanName } : null, payment_provider: null, plan_expires_at: o.expires ?? null }],
    plans: [{ id: "plan-pro", name: "pro", display_name: "Pro", bookings_feature_enabled: false }, { id: "plan-basic", name: "basic", display_name: "Basic", bookings_feature_enabled: false }],
    profiles: [{ user_id: "u1", name: "U", username: "u" }],
    payment_transactions: o.txs ?? [{ id: "t1", user_id: "u1", provider: "fapshi", provider_transaction_id: "TX1", plan_name: "pro", billing_interval: "monthly", amount: 5000, currency: "XAF", status: "pending" }],
  };
  const state = { userUpdateError: null, userUpdates: [], claims: 0, claimError: false };
  const builder = (table) => {
    const b = { op: "select", filters: [], payload: null };
    const match = (r) => b.filters.every(([k, v, neg]) => (neg ? r[k] !== v : r[k] === v));
    const run = () => {
      const rows = (db[table] ?? []).filter(match);
      if (b.op === "update") {
        if (table === "users") { if (state.userUpdateError) return { data: null, error: state.userUpdateError }; state.userUpdates.push({ ...b.payload }); }
        if (table === "payment_transactions") { if (state.claimError) return { data: null, error: { code: "57014" } }; if (b.payload.status === "success") state.claims += rows.length; }
        rows.forEach((r) => Object.assign(r, b.payload));
        return { data: rows.map((r) => ({ id: r.id })), error: null };
      }
      return { data: rows, error: null };
    };
    Object.assign(b, {
      select: () => b, update: (p) => { b.op = "update"; b.payload = p; return b; },
      eq: (k, v) => (b.filters.push([k, v, false]), b), neq: (k, v) => (b.filters.push([k, v, true]), b),
      single: async () => { const snap = run().data.map((r) => ({ ...r })); await new Promise((r) => setImmediate(r)); return { data: snap[0] ?? null, error: null }; },
      maybeSingle: async () => ({ data: run().data[0] ?? null, error: null }),
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    });
    return b;
  };
  server.createAdminClient = () => ({ from: builder });
  for (const k of Object.keys(sent)) sent[k] = 0;
  return { db, state };
}
const tx = (w, id = "t1") => w.db.payment_transactions.find((r) => r.id === id);
const apply = (id = "TX1", provider = "fapshi") => APPLY.applySuccessfulPayment({ provider, providerTransactionId: id });

// ---- 1. a confirmed subscription payment: grant, claim once, notify once; repeating it changes nothing
{
  const w = world();
  const r = await apply();
  eq("applied", r, { applied: true });
  eq("transaction is successful", tx(w).status, "success");
  eq("the plan is granted once with the paid plan, provider and interval", [w.state.userUpdates.length, w.state.userUpdates[0].plan_id, w.state.userUpdates[0].payment_provider, w.state.userUpdates[0].billing_interval], [1, "plan-pro", "fapshi", "monthly"]);
  const days = Math.round((Date.parse(w.state.userUpdates[0].plan_expires_at) - Date.now()) / 86_400_000);
  check("a monthly Mobile Money plan lasts about 30 days", days >= 29 && days <= 30, String(days));
  eq("the buyer is told once, the affiliate hook runs once", [sent.user, sent.affiliate], [1, 1]);
  const again = await apply();
  eq("a repeat is not applied", again, { applied: false });
  eq("...and writes nothing further (no second grant, claim or notification)", [w.state.userUpdates.length, w.state.claims, sent.user, sent.affiliate], [1, 1, 1, 1]);
}

// ---- 2. yearly = 365 days; Stripe never gets an expiry
{
  const w = world({ txs: [{ id: "t1", user_id: "u1", provider: "fapshi", provider_transaction_id: "TX1", plan_name: "pro", billing_interval: "yearly", amount: 50000, currency: "XAF", status: "pending" }] });
  await apply();
  const days = Math.round((Date.parse(w.state.userUpdates[0].plan_expires_at) - Date.now()) / 86_400_000);
  check("a yearly plan lasts about 365 days", days >= 364 && days <= 365, String(days));
  const s = world({ txs: [{ id: "t1", user_id: "u1", provider: "stripe", provider_transaction_id: "cs_1", plan_name: "pro", billing_interval: "monthly", amount: 5, currency: "USD", status: "pending" }] });
  await apply("cs_1", "stripe");
  eq("a Stripe subscription has no fixed expiry and keeps its provider", [s.state.userUpdates[0].plan_expires_at, s.state.userUpdates[0].payment_provider], [null, "stripe"]);
}

// ---- 3. a grant that fails is recoverable: pending, nothing notified, a later retry succeeds
{
  const w = world();
  console.error = () => {};
  w.state.userUpdateError = { code: "57014" };
  const r1 = await apply();
  w.state.userUpdateError = null;
  const mid = { status: tx(w).status, claims: w.state.claims, user: sent.user, affiliate: sent.affiliate };
  const r2 = await apply();
  console.error = origError;
  eq("first attempt: not applied", r1, { applied: false });
  eq("...transaction still pending, no claim, nothing notified", mid, { status: "pending", claims: 0, user: 0, affiliate: 0 });
  eq("the retry applies it", [r2, tx(w).status, sent.user], [{ applied: true }, "success", 1]);
}

// ---- 4. a claim that fails after the grant leaves the payment pending and retryable (the plan grant is absolute, so repeating it is harmless)
{
  const w = world();
  w.state.claimError = true;
  const r1 = await apply();
  const mid = [r1, tx(w).status, sent.user];
  w.state.claimError = false;
  const r2 = await apply();
  eq("claim failure: not applied, still pending, nobody notified", mid, [{ applied: false }, "pending", 0]);
  eq("...the retry completes it exactly once", [r2, tx(w).status, w.state.claims, sent.user], [{ applied: true }, "success", 1, 1]);
}

// ---- 5. simultaneous confirmations (customer poll + webhook + sweep): one claim, one set of notifications
{
  const w = world();
  const rs = await Promise.all([apply(), apply(), apply()]);
  eq("exactly one caller reports applied", rs.filter((r) => r.applied).length, 1);
  eq("one claim, one buyer notification, one affiliate hook", [w.state.claims, sent.user, sent.affiliate], [1, 1, 1]);
  eq("the transaction ends successful", tx(w).status, "success");
}

// ---- 6. nothing to apply
{
  const w = world({ txs: [{ id: "t1", user_id: "u1", provider: "fapshi", provider_transaction_id: "TX1", plan_name: "pro", billing_interval: "monthly", amount: 5000, currency: "XAF", status: "success" }] });
  eq("an already successful transaction is left alone", [await apply(), w.state.userUpdates.length, w.state.claims], [{ applied: false }, 0, 0]);
  const u = world();
  eq("an unknown transaction id is not applied", [await apply("NOPE"), u.state.userUpdates.length], [{ applied: false }, 0]);
  const p = world({ txs: [{ id: "t1", user_id: "u1", provider: "fapshi", provider_transaction_id: "attempt-abc", plan_name: "pro", billing_interval: "monthly", amount: 5000, currency: "XAF", status: "pending" }] });
  eq("a placeholder reference can only be applied if someone asks for exactly that text (no caller does; the browser never receives it)", [await apply("TX1"), p.state.userUpdates.length], [{ applied: false }, 0]);
  const n = world({ txs: [{ id: "t1", user_id: "u1", provider: "fapshi", provider_transaction_id: "TX1", plan_name: "no-such-plan", billing_interval: "monthly", amount: 5000, currency: "XAF", status: "pending" }] });
  eq("a plan that does not exist grants nothing and stays pending", [await apply(), n.state.userUpdates.length, tx(n).status], [{ applied: false }, 0, "pending"]);
}

// ---- 7. a Card + Subscription bundle is still recognised and granted
{
  const w = world({ txs: [{ id: "t1", user_id: "u1", provider: "fapshi", provider_transaction_id: "TX1", plan_name: "card_bundle:basic:30", billing_interval: "monthly", amount: 7000, currency: "XAF", status: "pending" }] });
  const r = await apply();
  eq("bundle applied, claimed once, buyer notified once", [r, tx(w).status, w.state.claims, sent.user], [{ applied: true }, "success", 1, 1]);
  eq("a free buyer is moved to the bundle's plan", [w.state.userUpdates[0].plan_id], ["plan-basic"]);
  eq("a repeat does nothing", [await apply(), w.state.claims], [{ applied: false }, 1]);
}

// ---- 7b. a bundle EXTENDS an existing plan (adds days): that must happen once per payment, whatever fails or overlaps
{
  const future = new Date(Date.now() + 10 * 86_400_000).toISOString();
  const bundleTx = () => [{ id: "t1", user_id: "u1", provider: "fapshi", provider_transaction_id: "TX1", plan_name: "card_bundle:basic:30", billing_interval: "monthly", amount: 7000, currency: "XAF", status: "pending" }];
  const mkb = () => world({ userPlanId: "plan-pro", userPlanName: "pro", expires: future, txs: bundleTx() });
  let w = mkb();
  const rs = await Promise.all([apply(), apply(), apply()]);
  eq("bundle: simultaneous confirmations extend the plan exactly once and notify once", [rs.filter((r) => r.applied).length, w.state.userUpdates.length, w.state.claims, sent.user], [1, 1, 1, 1]);
  w = mkb();
  w.state.claimError = true;
  const r1 = await apply();
  eq("bundle: when the claim FAILS nothing is extended (the extension only ever follows a won claim)", [r1, w.state.userUpdates.length, tx(w).status], [{ applied: false }, 0, "pending"]);
  w.state.claimError = false;
  const r2 = await apply();
  eq("bundle: the retry extends exactly once and completes the payment", [r2, w.state.userUpdates.length, tx(w).status, sent.user], [{ applied: true }, 1, "success", 1]);
  w = mkb();
  console.error = () => {};
  w.state.userUpdateError = { code: "57014" };
  const g1 = await apply();
  const mid = [g1, tx(w).status, sent.user, sent.affiliate];
  w.state.userUpdateError = null;
  const g2 = await apply();
  const g3 = await apply();
  console.error = origError;
  eq("bundle: a plan write that FAILS hands the claim back (pending, nobody notified) so it is retried", mid, [{ applied: false }, "pending", 0, 0]);
  eq("bundle: the retry extends once; a further repeat adds nothing", [g2, g3, w.state.userUpdates.length, tx(w).status, sent.user], [{ applied: true }, { applied: false }, 1, "success", 1]);
  const missing = world({ txs: [{ id: "t1", user_id: "u1", provider: "fapshi", provider_transaction_id: "TX1", plan_name: "card_bundle:nonexistent:30", billing_interval: "monthly", amount: 7000, currency: "XAF", status: "pending" }] });
  console.error = () => {};
  const m1 = await apply();
  console.error = origError;
  eq("bundle: a target plan that does not exist is not reported as a successful payment", [m1, tx(missing).status, sent.user], [{ applied: false }, "pending", 0]);
  const fresh = world({ txs: bundleTx() });
  await apply();
  eq("bundle: a free buyer is granted the plan once, with a 30 day expiry", [fresh.state.userUpdates.length, fresh.state.userUpdates[0]?.plan_id, Math.round((Date.parse(fresh.state.userUpdates[0]?.plan_expires_at) - Date.now()) / 86_400_000)], [1, "plan-basic", 30]);
}

// ---- 8. markFailedPayment never downgrades a success and only touches its own row
{
  const rows = [
    { id: "a", user_id: "u1", provider: "fapshi", provider_transaction_id: "P1", plan_name: "pro", billing_interval: "monthly", amount: 1, currency: "XAF", status: "pending" },
    { id: "b", user_id: "u1", provider: "fapshi", provider_transaction_id: "S1", plan_name: "pro", billing_interval: "monthly", amount: 1, currency: "XAF", status: "success" },
    { id: "c", user_id: "u1", provider: "stripe", provider_transaction_id: "P1", plan_name: "pro", billing_interval: "monthly", amount: 1, currency: "USD", status: "pending" },
    { id: "d", user_id: "u1", provider: "fapshi", provider_transaction_id: "P2", plan_name: "pro", billing_interval: "monthly", amount: 1, currency: "XAF", status: "pending" },
  ];
  const w = world({ txs: rows });
  await APPLY.markFailedPayment("fapshi", "P1");
  await APPLY.markFailedPayment("fapshi", "S1");
  await APPLY.markFailedPayment("fapshi", "UNKNOWN");
  eq("only the matching pending row fails; a success is never downgraded; other provider and other id untouched", w.db.payment_transactions.map((r) => r.status), ["failed", "success", "pending", "pending"]);
  const f = world({ txs: [{ ...rows[0], status: "failed" }] });
  await apply("P1");
  eq("a payment recorded as failed that the provider later confirms is still applied (a failed mark is never final)", [tx(f, "a").status], ["success"]);
}

// ---- 9. only the plan lanes reach the confirmation path
{
  const importers = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(e.name) && fs.readFileSync(p, "utf8").includes("@/lib/applyPayment")) importers.push(path.relative(REPO, p).split(path.sep).join("/")); } };
  walk(path.join(REPO, "src"));
  eq("the only importers of applyPayment", importers.sort(), [
    "src/app/api/billing/fapshi/status/[transId]/route.ts",
    "src/app/api/billing/fapshi/webhook/route.ts",
    "src/app/api/cron/reconcile-plan-payments/route.ts",
  ].sort());
}

console.error = origError;
console.log(`applyPaymentSafety: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
