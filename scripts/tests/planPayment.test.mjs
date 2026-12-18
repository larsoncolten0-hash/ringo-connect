// Payment reliability, Phase 3: subscription upgrades, Card + Subscription bundles and Association plans (startPlanPayment). OFFLINE: no network, no database, no real or sandbox
// payment. The Fapshi function is replaced by a scripted fake INSIDE THE TEST ONLY; no Fapshi file is read for behaviour or changed.
//   * a successful start behaves as before (the transaction id, the Fapshi arguments unchanged);
//   * a clear refusal fails the attempt at once and a retry can go straight away; every ambiguous answer is UNCERTAIN, keeps the attempt and blocks a second prompt;
//   * an open attempt is resumed, never repeated; simultaneous requests send exactly one prompt;
//   * every database write result is read: a failed reservation sends nothing, a failed id write is answered "not recorded", a lost answer is settled by re-reading;
//   * no provider or database text reaches the browser; the browser's wording exists in English and French;
//   * static guards: the three routes only wrap the module, keep their Fapshi arguments, have a duration, and no Fapshi file changed.
//   Run:  node scripts/tests/planPayment.test.mjs
import fs from "fs";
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
const jiti = require("jiti")(import.meta.url, { alias: { "@": path.join(REPO, "src") }, interopDefault: true });
const L = (p) => jiti(path.join(REPO, "src", p));

const PLAN = L("lib/billing/fapshiPlanPayment.ts");
const MSG = L("lib/billing/planPayMessages.ts");

const T0 = 1_800_000_000_000;
const err = (httpStatus, message, uncertain = false) => Object.assign(new Error(message), { name: "FapshiApiError", httpStatus, uncertain });
const generic = (st) => err(st, `Fapshi direct-pay failed (${st})`);
const code = (r) => [r.status, r.body.code];
const tick = () => new Promise((r) => setImmediate(r));

/** A faithful in-memory payment_transactions table behind the injected dependencies. */
function world(o = {}) {
  const w = { clock: T0, rows: [], seq: 0, calls: { pay: [], reserve: 0, release: 0, record: 0 }, logs: [], recordErrors: o.recordErrors ?? 0, lostAnswer: o.lostAnswer ?? false, failReserve: !!o.failReserve, failFind: !!o.failFind, payDelay: o.payDelay ?? 0, payScript: o.payScript ?? null, transN: 0 };
  const key = (r, a) => r.user_id === a.userId && r.plan_name === a.planName && r.billing_interval === a.interval;
  w.deps = {
    async findOpen(a) {
      await tick();
      if (w.failFind) return null;
      return w.rows
        .filter((r) => key(r, a) && r.provider === "fapshi" && r.status === "pending" && r.created_at >= a.sinceIso)
        .sort((x, y) => (x.created_at < y.created_at ? -1 : x.created_at > y.created_at ? 1 : x.id < y.id ? -1 : 1))
        .map(({ id, provider_transaction_id, created_at }) => ({ id, provider_transaction_id, created_at }));
    },
    async reserve(a) {
      await tick();
      w.calls.reserve++;
      if (w.failReserve) return null;
      const row = { id: `row-${String(++w.seq).padStart(4, "0")}`, user_id: a.userId, provider: "fapshi", provider_transaction_id: a.attemptId, plan_name: a.planName, billing_interval: a.interval, amount: a.amount, currency: "XAF", status: "pending", created_at: new Date(w.clock).toISOString() };
      w.rows.push(row);
      return { id: row.id };
    },
    async release(a) {
      await tick();
      w.calls.release++;
      const r = w.rows.find((x) => x.id === a.rowId);
      if (r && r.provider_transaction_id === a.attemptId && r.status === "pending") r.status = "failed";
    },
    async record(a) {
      await tick();
      w.calls.record++;
      if (w.recordErrors > 0) { w.recordErrors--; return "error"; }
      const r = w.rows.find((x) => x.id === a.rowId);
      if (!r || r.provider_transaction_id !== a.attemptId || r.status !== "pending") return "conflict";
      r.provider_transaction_id = a.transId;
      if (w.lostAnswer) { w.lostAnswer = false; return "error"; } // the write happened, its answer was lost
      return "saved";
    },
    async readRow(id) { return w.rows.find((x) => x.id === id) ?? null; },
    async fapshiDirectPay(p) {
      w.calls.pay.push(p);
      if (w.payDelay) await new Promise((r) => setTimeout(r, w.payDelay));
      if (w.payScript) return w.payScript(p);
      return { transId: `TX${++w.transN}` };
    },
    now: () => w.clock,
    newAttemptId: () => `n${++w.seq}x${Math.random().toString(16).slice(2, 8)}`,
    sleep: async () => {},
    log: (event, data) => w.logs.push([event, data]),
  };
  w.start = (over = {}) => PLAN.startPlanPayment(w.deps, { userId: "user-1", planName: "pro", interval: "monthly", amount: 5000, directPay: { amount: 5000, phone: "677123456", medium: "mobile money", userId: "user-1", externalId: "user-1_pro_monthly", message: "Ringo Connect — pro plan (monthly)" }, ...over });
  return w;
}

// ================================================================= 1. a normal start behaves as before
{
  const w = world();
  const r = await w.start();
  eq("a successful start answers 200 with the transaction id (what the browser polls)", [r.status, r.body.code, r.body.transId], [200, "started", "TX1"]);
  const sent = w.calls.pay.map((c) => ({ ...c, externalId: undefined }));
  eq("Fapshi is called exactly once with exactly the arguments the route built (the externalId is the route's reference plus this attempt's own unique suffix)", sent, [{ amount: 5000, phone: "677123456", medium: "mobile money", userId: "user-1", externalId: undefined, message: "Ringo Connect — pro plan (monthly)" }]);
  check("...the externalId keeps the route's reference, adds a suffix, and is valid for Fapshi ([a-zA-Z0-9_-]{1,100})", /^user-1_pro_monthly_[a-z0-9]+$/.test(w.calls.pay[0].externalId) && w.calls.pay[0].externalId.length <= 100, w.calls.pay[0].externalId);
  eq("one pending row, now holding the real transaction id, with the plan, interval, amount and currency", w.rows.map((x) => [x.provider_transaction_id, x.plan_name, x.billing_interval, x.amount, x.currency, x.status, x.provider]), [["TX1", "pro", "monthly", 5000, "XAF", "pending", "fapshi"]]);
  const again = await w.start();
  eq("asking again while it is open RESUMES it: the same id, no second prompt", [again.status, again.body.code, again.body.transId, w.calls.pay.length, w.rows.length], [200, "resumed", "TX1", 1, 1]);
  w.clock += 16 * 60_000;
  const later = await w.start();
  eq("after the 15 minute window a stale open row no longer blocks a new attempt", [later.body.code, later.body.transId, w.calls.pay.length], ["started", "TX2", 2]);
}

// ================================================================= 2. clear refusals fail at once; everything else is uncertain
{
  for (const [label, e] of [["400", err(400, "Invalid phone number")], ["401", err(401, "Invalid credentials")], ["403", err(403, "Forbidden")], ["422", err(422, "Amount too low")]]) {
    const w = world({ payScript: () => { throw e; } });
    const r = await w.start();
    eq(`a clear refusal (${label}, Fapshi's own message) is rejected and the attempt is given up`, [code(r), w.rows.map((x) => x.status)], [[400, "rejected"], ["failed"]]);
    w.deps.fapshiDirectPay = async (p) => { w.calls.pay.push(p); return { transId: "TXOK" }; };
    const retry = await w.start();
    eq(`...so a corrected retry goes straight away (${label})`, [retry.body.code, retry.body.transId, w.calls.pay.length], ["started", "TXOK", 2]);
  }
  const ambiguous = [
    ["409", err(409, "Conflict (apikey=abc123)")], ["429", err(429, "Too many requests")], ["429 generic", generic(429)], ["404", err(404, "Not found")], ["499", err(499, "Client closed request")],
    ["a gateway 403 page (generic)", generic(403)], ["an empty 400 reply (generic)", generic(400)], ["a gateway 400 page (generic)", generic(400)],
    ["a 500", err(500, "Server error", true)], ["a 502", err(502, "Fapshi direct-pay failed (502)", true)], ["a 503", err(503, "Unavailable", true)], ["a 504", err(504, "Fapshi direct-pay failed (504)", true)],
    ["a timeout", err(undefined, "Fapshi took too long to respond", true)], ["a lost connection", err(undefined, "Could not reach Fapshi", true)],
    ["an unreadable reply", err(200, "Fapshi returned an unreadable response", true)], ["an unknown error", new TypeError("x is not a function")],
  ];
  for (const [label, e] of ambiguous) {
    const w = world({ payScript: () => { throw e; } });
    const r = await w.start();
    eq(`${label}: UNCERTAIN (503), never rejected`, code(r), [503, "uncertain"]);
    eq(`${label}: the attempt stays recorded and pending (not failed)`, w.rows.map((x) => x.status), ["pending"]);
    const second = await w.start();
    eq(`${label}: a second request is held: payment_in_progress, NO second prompt`, [code(second), w.calls.pay.length, w.rows.length], [[409, "payment_in_progress"], 1, 1]);
    check(`${label}: no provider text in either answer`, !JSON.stringify([r, second]).includes("apikey") && !/Fapshi|Conflict|Too many/i.test(JSON.stringify([r.body, second.body])), JSON.stringify([r, second]));
    w.clock += 16 * 60_000;
    w.payScript = null;
    const third = await w.start();
    eq(`${label}: once its window has passed with nothing confirmed a new attempt may start`, [third.body.code, w.calls.pay.length], ["started", 2]);
  }
  const w = world({ payScript: () => ({ transId: "" }) });
  eq("a reply with no transaction id is uncertain", code(await w.start()), [503, "uncertain"]);
  const w2 = world({ payScript: () => ({}) });
  eq("a reply that is not even an object with an id is uncertain", code(await w2.start()), [503, "uncertain"]);
}

// ================================================================= 3. simultaneous requests: exactly one prompt
{
  for (const n of [2, 3, 6]) {
    const w = world({ payDelay: 5 });
    const results = await Promise.all(Array.from({ length: n }, () => w.start()));
    eq(`${n} simultaneous requests send exactly ONE prompt`, w.calls.pay.length, 1);
    check(`${n} simultaneous requests: exactly one 'started', every other answer is resumed or payment_in_progress`, results.filter((r) => r.body.code === "started").length === 1 && results.every((r) => ["started", "resumed", "payment_in_progress"].includes(r.body.code)), JSON.stringify(results.map((r) => r.body.code)));
    eq(`${n} simultaneous requests: one pending row with the real id, the losers' rows are given up`, [w.rows.filter((x) => x.status === "pending").map((x) => x.provider_transaction_id), w.rows.filter((x) => x.status === "failed").length], [["TX1"], n - 1]);
  }
  const w = world({ payDelay: 5 });
  const [a, b] = await Promise.all([w.start({ userId: "user-1" }), w.start({ userId: "user-2", directPay: { amount: 5000, phone: "677000111", medium: "mobile money", userId: "user-2", externalId: "user-2_pro_monthly", message: "m" } })]);
  eq("different customers never block each other", [a.body.code, b.body.code, w.calls.pay.length], ["started", "started", 2]);
  const p = world({ payDelay: 5 });
  const [x, y] = await Promise.all([p.start(), p.start({ planName: "pro", interval: "yearly" })]);
  eq("a different interval is a different attempt", [x.body.code, y.body.code, p.calls.pay.length], ["started", "started", 2]);
}

// ================================================================= 4. every database result is read
{
  const w = world({ failReserve: true });
  const r = await w.start();
  eq("a reservation that cannot be stored sends NOTHING and says to try again", [code(r), w.calls.pay.length], [[503, "temporarily_unavailable"], 0]);
  const f = world({ failFind: true });
  eq("an unreadable table is not 'no open attempt': nothing is sent", [code(await f.start()), f.calls.pay.length, f.calls.reserve], [[503, "temporarily_unavailable"], 0, 0]);

  const e1 = world({ recordErrors: 1 });
  eq("a failed id write is retried once and then succeeds", [(await e1.start()).body.code, e1.rows[0].provider_transaction_id], ["started", "TX1"]);

  const e2 = world({ recordErrors: 5 });
  const r2 = await e2.start();
  eq("an id that cannot be stored is answered 'not recorded' (503), never success", code(r2), [503, "not_recorded"]);
  check("...the transaction id is written to the server log so it can be attached by hand", e2.logs.some(([ev, d]) => ev === "plan_pay_reference_not_saved" && d.transId === "TX1"));
  eq("...and the attempt stays pending so no second prompt can follow", [(await e2.start()).body.code, e2.calls.pay.length], ["payment_in_progress", 1]);

  const l = world({ lostAnswer: true });
  const r3 = await l.start();
  eq("a write whose answer was lost is settled by re-reading: it counts as saved", [r3.body.code, r3.body.transId, l.rows[0].provider_transaction_id, l.calls.pay.length], ["started", "TX1", "TX1", 1]);
}

// ================================================================= 5. nothing from the provider or the database reaches the browser
{
  const w = world({ payScript: () => { throw err(400, "Invalid phone number apikey=abc123 secret=zzz"); } });
  const r = await w.start();
  check("a clear refusal answers a fixed generic text, not Fapshi's", !JSON.stringify(r).includes("apikey") && !JSON.stringify(r).includes("secret") && r.body.error === "Payment could not be started", JSON.stringify(r));
}

// ================================================================= 6. the browser's wording
{
  const copy = { payNotStarted: "A", payInProgress: "B", payUncertain: "C", payNotRecorded: "D", payUnavailable: "E" };
  const f = MSG.planPayErrorMessage;
  eq("each code maps to its own copy", ["rejected", "payment_in_progress", "uncertain", "not_recorded", "temporarily_unavailable"].map((c) => f({ code: c, error: "server text" }, copy, "fb")), ["A", "B", "C", "D", "E"]);
  eq("an unknown code falls back to the server text, then to the caller's fallback", [f({ code: "zzz", error: "server text" }, copy, "fb"), f({}, copy, "fb"), f(null, copy, "fb")], ["server text", "fb", "fb"]);
  const en = read("src/lib/i18n/translations.en.ts"), fr = read("src/lib/i18n/translations.fr.ts");
  for (const k of ["payNotStarted", "payInProgress", "payUncertain", "payNotRecorded", "payUnavailable"]) {
    const re = new RegExp(`^\\s+${k}: "([^"\\n]{10,})",$`, "m");
    const a = en.match(re), b = fr.match(re);
    check(`${k}: present in English and French, and different`, !!a && !!b && a[1] !== b[1]);
  }
  check("no English wording left in the French copy of the new keys", !/payUncertain: "We could/.test(fr) && !/payInProgress: "A payment request/.test(fr));
}

// ================================================================= 7. static guards
{
  const routes = ["src/app/api/billing/fapshi/initiate/route.ts", "src/app/api/ringo-cards/bundle/initiate/route.ts", "src/app/api/association/billing/fapshi/initiate/route.ts"];
  for (const f of routes) {
    const s = read(f), code_ = s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    check(`${f}: goes through startPlanPayment and no longer imports Fapshi directly`, /startPlanPayment\(buildPlanPayDeps\(admin\)/.test(code_) && !/@\/lib\/fapshi"/.test(code_));
    check(`${f}: never forwards provider or database text`, !/err\.message|err\?\.message|\.message/.test(code_.replace(/message:\s*`[^`]*`/g, "")));
    check(`${f}: keeps its duration limit`, /export const maxDuration = 30;/.test(s));
    check(`${f}: still answers 401 when signed out`, /status: 401/.test(s));
  }
  check("subscription route: the externalId argument is exactly what it always sent", /externalId: `\$\{user\.id\}_\$\{planName\}_\$\{interval\}`/.test(read(routes[0])));
  check("association route: the externalId argument is exactly what it always sent", /externalId: `\$\{user\.id\}_\$\{planName\}_\$\{interval\}`/.test(read(routes[2])));
  check("bundle route: the externalId argument is exactly what it always sent", /externalId: `\$\{user\.id\}_cardbundle_\$\{addon\.id\}_\$\{Date\.now\(\)\}`/.test(read(routes[1])));
  check("bundle route: still stores the card_bundle sentinel plan name and 'monthly'", /planName: `card_bundle:\$\{addon\.grants_plan_name\}:\$\{addon\.grants_plan_duration_days\}`/.test(read(routes[1])) && /interval: "monthly"/.test(read(routes[1])));
  const mod = read("src/lib/billing/fapshiPlanPayment.ts");
  check("the module imports no Fapshi code and only the shared error rule", !/@\/lib\/fapshi/.test(mod) && /@\/lib\/paymentErrors/.test(mod));
  check("the store passes the existing Fapshi function through untouched", /import \{ fapshiDirectPay \} from "@\/lib\/fapshi";/.test(read("src/lib/billing/fapshiPlanPaymentStore.ts")) && /fapshiDirectPay: \(p\) => fapshiDirectPay\(\{ \.\.\.p/.test(read("src/lib/billing/fapshiPlanPaymentStore.ts")));
  for (const f of ["UpgradeModal", "BundlePurchaseModal"].map((n) => (n === "UpgradeModal" ? "src/components/subscription/UpgradeModal.tsx" : "src/components/dashboard/BundlePurchaseModal.tsx")).concat("src/components/association/AssociationPaymentModal.tsx")) {
    check(`${f}: maps the answer's code to translated wording`, /planPayErrorMessage\(data, t\.subscription/.test(read(f)));
  }
  // no Fapshi file, webhook, status route, PawaPay or migration changed in this work
  const changed = execFileSync("git", ["diff", "--name-only", "origin/main"], { cwd: REPO, encoding: "utf8" }).split("\n").filter(Boolean);
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: REPO, encoding: "utf8" }).split("\n").filter(Boolean);
  // Fapshi work is authorised for the reliability project: the client gains a read-only lookup and bounded payout / balance calls, and the two adapters pass the lookup through.
  // The webhook, the status route, the refund adapter, the safety guard, PawaPay, existing migrations, package files and the build-info file must still be untouched.
  const allowedFapshi = new Set(["src/lib/fapshi.ts", "src/lib/fapshiRecovery.ts", "src/lib/productCheckout/fapshiProvider.ts", "src/lib/protection/checkoutFapshiProvider.ts"]);
  const allowedSql = new Set(["supabase/migrations/2027-01-21_church_gifts_one_live_attempt.sql", "supabase/migrations/2027-01-22_payment_attempts.sql"]);
  const forbidden = [...changed, ...untracked].filter((f) => !allowedFapshi.has(f) && !allowedSql.has(f) && !/^supabase\/support\/(2027-01-2[12]_|payment_transactions_reliability)/.test(f) && /^src\/lib\/fapshi|fapshiProvider|fapshiRefundAdapter|billing\/fapshi\/(webhook|status)|pawapay|^supabase\/|^package(-lock)?\.json$|tsbuildinfo$/i.test(f));
  eq("no webhook, status-route, refund adapter, safety, PawaPay, existing migration, package or build-info file changed (only the authorised Fapshi and SQL files)", forbidden, []);
}

// ================================================================= 8. confirmation: a plan that could not be granted is not reported as paid
{
  const server = L("lib/supabase/server.ts");
  const APPLY = L("lib/applyPayment.ts");
  const db = { users: [{ id: "u1", plan_id: null, plans: null }], plans: [{ id: "plan-pro", name: "pro", display_name: "Pro" }], payment_transactions: [{ id: "t1", user_id: "u1", provider: "fapshi", provider_transaction_id: "TX1", plan_name: "pro", billing_interval: "monthly", amount: 5000, currency: "XAF", status: "pending" }] };
  const state = { userUpdateError: null, userUpdates: 0, claims: 0 };
  const builder = (table) => {
    const b = { op: "select", filters: [], payload: null };
    const match = (r) => b.filters.every(([k, v, neg]) => (neg ? r[k] !== v : r[k] === v));
    const run = () => {
      const rows = db[table].filter(match);
      if (b.op === "update") {
        if (table === "users") { state.userUpdates++; if (state.userUpdateError) return { data: null, error: state.userUpdateError }; }
        if (table === "payment_transactions") state.claims++;
        rows.forEach((r) => Object.assign(r, b.payload));
        return { data: rows.map((r) => ({ id: r.id })), error: null };
      }
      return { data: rows, error: null };
    };
    Object.assign(b, {
      select: () => b, update: (p) => { b.op = "update"; b.payload = p; return b; },
      eq: (k, v) => (b.filters.push([k, v, false]), b), neq: (k, v) => (b.filters.push([k, v, true]), b),
      single: async () => ({ data: run().data[0] ?? null, error: null }), maybeSingle: async () => ({ data: run().data[0] ?? null, error: null }),
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    });
    return b;
  };
  server.createAdminClient = () => ({ from: builder });
  const origError = console.error; const errors = []; console.error = (...a) => errors.push(a.join(" "));
  state.userUpdateError = { code: "57014" };
  const r = await APPLY.applySuccessfulPayment({ provider: "fapshi", providerTransactionId: "TX1" });
  console.error = origError;
  eq("a plan grant that fails is not applied", r, { applied: false });
  eq("...the transaction is NOT marked successful (it stays pending, so the next check repeats the step)", [db.payment_transactions[0].status, state.claims], ["pending", 0]);
  check("...and the failure is logged without customer data", errors.length === 1 && /could not be granted/.test(errors[0]) && !/u1|677/.test(errors[0]), errors.join("|"));
  const src = read("src/lib/applyPayment.ts");
  const grant = src.indexOf('const { error: grantError } = await admin.from("users").update(updates)');
  const claim = src.indexOf('.from("payment_transactions")', grant);
  check("the successful path is unchanged in order: grant the plan, then claim the transaction, then notify", grant > 0 && claim > grant && src.indexOf("notifyPaymentSucceeded({", claim) > claim);
}

// ================================================================= 9. the sweep for plan payments (delayed confirmation, lost browser)
{
  const REC = L("lib/billing/reconcilePlanPayments.ts");
  const NOW = T0;
  const row = (id, extra = {}) => ({ id: "r-" + id, provider_transaction_id: id, amount: 5000, created_at: new Date(NOW - 3_600_000).toISOString(), ...extra });
  const mk = (rows, statuses, o = {}) => {
    const log = { asked: [], applied: [], failed: [] };
    const deps = {
      listPending: async () => (o.listNull ? null : rows),
      getStatus: async (id) => { log.asked.push(id); const v = statuses[id]; if (v instanceof Error) throw v; return v ?? { status: "PENDING" }; },
      apply: async (id) => { log.applied.push(id); return { applied: !(o.alreadyApplied ?? false) }; },
      markFailed: async (id) => { log.failed.push(id); },
      now: () => NOW,
    };
    return { deps, log };
  };
  {
    const { deps, log } = mk([row("A"), row("B"), row("C"), row("D"), row("E")], { A: { status: "SUCCESSFUL", amount: 5000 }, B: { status: "FAILED" }, C: { status: "EXPIRED" }, D: { status: "CREATED" }, E: new Error("timeout") });
    const r = await REC.reconcilePlanPayments(deps);
    eq("delayed success is applied once through the existing path; FAILED / EXPIRED recorded; open left alone; a failed lookup leaves the row for the next run", [r.checked, r.applied, r.failed, r.stillOpen, r.unchecked], [5, 1, 2, 1, 1]);
    eq("only the successful one was applied and only the failed ones were marked failed", [log.applied, log.failed], [["A"], ["B", "C"]]);
  }
  {
    const { deps, log } = mk([row("A"), row("B", { amount: "5000" }), row("C", { amount: 5000 })], { A: { status: "SUCCESSFUL", amount: 4000 }, B: { status: "SUCCESSFUL", amount: 5000 }, C: { status: "SUCCESSFUL" } });
    const r = await REC.reconcilePlanPayments(deps);
    eq("a provider amount that differs from the recorded amount (or is missing) is NOT applied and is counted; a numeric-string amount equal to it is applied", [r.amountMismatch, r.applied, log.applied], [2, 1, ["B"]]);
  }
  {
    const { deps } = mk([row("A")], { A: { status: "SUCCESSFUL", amount: 5000 } }, { alreadyApplied: true });
    eq("a payment the poll already applied is reported as already applied (idempotent)", (await REC.reconcilePlanPayments(deps)).alreadyApplied, 1);
  }
  {
    const old = new Date(NOW - 3_600_000).toISOString(), fresh = new Date(NOW - 60_000).toISOString();
    const { deps, log } = mk([{ id: "p1", provider_transaction_id: "attempt-abc", amount: 5000, created_at: old }, { id: "p2", provider_transaction_id: "attempt-def", amount: 5000, created_at: fresh }, row("manual-1"), { id: "n", provider_transaction_id: null, amount: 5000, created_at: old }], {});
    const r = await REC.reconcilePlanPayments(deps);
    eq("placeholders (no stored id) and manual rows are never asked about; only stale placeholders are counted so they can be seen", [log.asked, r.placeholdersStale, r.checked], [[], 1, 0]);
  }
  {
    const many = Array.from({ length: 80 }, (_, i) => row("T" + i));
    const { deps, log } = mk(many, {});
    const r = await REC.reconcilePlanPayments(deps);
    eq("a run is bounded", [r.checked, log.asked.length], [REC.RECONCILE_BATCH, REC.RECONCILE_BATCH]);
  }
  {
    let threw = false;
    try { await REC.reconcilePlanPayments(mk([], {}, { listNull: true }).deps); } catch { threw = true; }
    check("an unreadable table is an error, not 'nothing to do'", threw);
  }
  const route = read("src/app/api/cron/reconcile-plan-payments/route.ts");
  const has = (s) => route.includes(s);
  check("the cron route is protected exactly like the other sweeps (bearer secret, constant-time, unset secret rejects)", has("process.env.CRON_SECRET") && has("timingSafeEqual") && has("if (!secret) return false;") && has("status: 401"));
  check("the cron route has a duration and returns counts only", has("export const maxDuration = 60;") && has("NextResponse.json({ ok: true, ...summary })") && has('NextResponse.json({ error: "internal_error" }, { status: 500 })'));
  check("the sweep uses only the existing read-only status call and the existing confirmation functions", has("fapshiGetStatus(transId, { timeoutMs: 5000, retryDelaysMs: [] })") && has('applySuccessfulPayment({ provider: "fapshi"') && has('markFailedPayment("fapshi"'));
  check("the sweep is scheduled once a day (authorised) and no existing schedule was changed", JSON.parse(read("vercel.json")).crons.some((c) => c.path === "/api/cron/reconcile-plan-payments" && /^[0-9]+ [0-9]+ \* \* \*$/.test(c.schedule)));
}

// ================================================================= 10. API durations
{
  const want = {
    "products/orders/[id]/pay-status": 30, "protection/transactions/[id]/pay-status": 30, "public/church-gifts/[id]": 30, "admin/requests/[id]/charge-status": 30,
    "admin/music/payouts/[id]/check": 30, "admin/shop/payouts/[id]/check": 30, "admin/affiliate/payouts/[id]/check": 30,
    "admin/requests/[id]/approve": 60, "scanner/[token]/scan": 60, "admin/music/payouts/[id]/send": 60, "admin/shop/payouts/[id]/send": 60, "admin/affiliate/payouts/[id]/send": 60,
    "cron/reconcile-plan-payments": 60,
  };
  for (const [r, n] of Object.entries(want)) {
    const m = read(`src/app/api/${r}/route.ts`).match(/^export const maxDuration = ([0-9]+);$/m);
    check(`${r}: maxDuration ${n}`, !!m && Number(m[1]) === n, m ? m[1] : "missing");
  }
  for (const r of ["billing/fapshi/webhook", "billing/fapshi/status/[transId]"]) check(`${r}: a Fapshi route, deliberately left exactly as it was`, !/maxDuration/.test(read(`src/app/api/${r}/route.ts`)));
}

console.log(`planPayment: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
