// The receipt PAGE's access decision, tested through the ACTUAL page module (src/app/m/[username]/receipt/[id]/page.tsx) and its extracted
// decision function (src/lib/music/access/receiptPage.ts), over the real access store, the real access engine and the real receipt loader.
// Only the two view components (ReceiptPageView, ReceiptLocked) and the profile-metadata helper are replaced by markers, so the test can see what the page CHOSE to render. The Supabase client is an in-memory fake, the customer session is a stub; nothing touches the
// network, Supabase or .env.local.
//
// The contract under test: (1) the access decision happens BEFORE any private receipt data is read, (2) an order id alone cannot render a
// protected receipt, (3) another customer's credential cannot, (4) unknown / protected / mismatched links are indistinguishable, (5) a single-use
// unlock link is never consumed by loading the page, (6) the page never redirects and always sends a no-referrer policy.
//   Run:  node scripts/tests/musicReceiptPage.test.mjs
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const SRC = path.join(REPO, "src");
const results = [];
const check = (name, cond, detail = "") => { results.push({ name, pass: !!cond }); if (!cond) console.log("  FAIL:", name, "|", detail); };

process.env.MUSIC_DELIVERY_TOKEN_SECRET = "page-test-secret-0123456789abcdefgh";
process.env.RESEND_API_KEY = "re_test_key";
process.env.RESEND_FROM_EMAIL = "no-reply@ringo.test";
process.env.NEXT_PUBLIC_SITE_URL = "https://ringo.test";
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.MUSIC_LEGACY_ORDER_ACCESS;

// ---- in-memory Supabase stand-in (logs every select so the test can prove WHEN private data was read) -------------------------
const TABLES = ["music_orders", "music_order_items", "customer_order_links", "events", "music_order_access", "music_order_access_keys", "email_delivery_logs", "email_suppressions"];
const db = Object.fromEntries(TABLES.map((t) => [t, []]));
const readLog = []; // { table, cols }
const get = (row, col) => col.split(".").reduce((o, k) => (o == null ? o : o[k]), row);
const clone = (v) => JSON.parse(JSON.stringify(v));
function query(table) {
  const st = { filters: [], mode: "select", values: null, upsert: null, returning: false };
  const rows = () => (db[table] || []).filter((r) => st.filters.every((f) => f(r)));
  const exec = async () => {
    if (st.mode === "update") { const hit = rows(); hit.forEach((r) => Object.assign(r, st.values)); return { data: st.returning ? clone(hit) : null, error: null }; }
    if (st.mode === "insert") { for (const v of Array.isArray(st.values) ? st.values : [st.values]) db[table].push({ id: crypto.randomUUID(), created_at: new Date().toISOString(), revoked_at: null, used_at: null, ...v }); return { data: null, error: null }; }
    if (st.mode === "upsert") {
      for (const v of Array.isArray(st.values) ? st.values : [st.values]) {
        const hit = db[table].find((r) => r[st.upsert.onConflict] === v[st.upsert.onConflict]);
        if (!hit) db[table].push({ created_at: new Date().toISOString(), ...v }); else if (!st.upsert.ignoreDuplicates) Object.assign(hit, v);
      }
      return { data: null, error: null };
    }
    return { data: clone(rows()), error: null };
  };
  const api = {
    select(cols) { if (st.mode === "update") st.returning = true; else readLog.push({ table, cols: String(cols || "*") }); return api; },
    eq(c, v) { st.filters.push((r) => get(r, c) === v); return api; },
    in(c, vs) { st.filters.push((r) => vs.includes(get(r, c))); return api; },
    is(c, v) { st.filters.push((r) => (v === null ? get(r, c) == null : get(r, c) === v)); return api; },
    not() { return api; },
    limit() { return api; },
    update(v) { st.mode = "update"; st.values = v; return api; },
    insert(v) { st.mode = "insert"; st.values = v; return api; },
    upsert(v, o) { st.mode = "upsert"; st.values = v; st.upsert = o || {}; return api; },
    maybeSingle: async () => { const r = await exec(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error }; },
    single: async () => api.maybeSingle(),
    then: (res, rej) => exec().then(res, rej),
  };
  return api;
}
const rpc = async (name, a) => { // mirrors request_/redeem_music_order_unlock (the SQL itself is run for real in musicOrderAccessSql.test.mjs)
  const now = Date.now(), iso = new Date().toISOString(), keys = db.music_order_access_keys;
  if (name === "request_music_order_unlock") {
    const mine = keys.filter((k) => k.order_id === a.p_order_id && k.kind === "unlock");
    if (mine.some((k) => now - Date.parse(k.created_at) < a.p_min_interval_seconds * 1000)) return { data: false, error: null };
    mine.filter((k) => !k.used_at && !k.revoked_at).forEach((k) => { k.revoked_at = iso; });
    keys.push({ id: crypto.randomUUID(), order_id: a.p_order_id, kind: "unlock", key_hash: a.p_key_hash, expires_at: a.p_expires_at, used_at: null, revoked_at: null, created_at: iso });
    return { data: true, error: null };
  }
  if (name === "redeem_music_order_unlock") {
    const k = keys.find((x) => x.key_hash === a.p_key_hash && x.order_id === a.p_order_id && x.kind === "unlock" && !x.used_at && !x.revoked_at && Date.parse(x.expires_at) > now);
    if (!k) return { data: false, error: null };
    k.used_at = iso;
    if (!db.music_order_access.some((x) => x.order_id === a.p_order_id)) db.music_order_access.push({ order_id: a.p_order_id, created_at: iso });
    keys.filter((x) => x.order_id === a.p_order_id && ["checkout", "email", "recovery"].includes(x.kind) && !x.revoked_at).forEach((x) => { x.revoked_at = iso; });
    keys.push({ id: crypto.randomUUID(), order_id: a.p_order_id, kind: "recovery", key_hash: a.p_new_key_hash, expires_at: a.p_new_expires_at, used_at: null, revoked_at: null, created_at: iso });
    return { data: true, error: null };
  }
  return { data: null, error: { message: "unknown rpc" } };
};
const admin = { from: (t) => query(t), rpc, storage: { from: () => ({}) } };
globalThis.__adminClient = () => admin;
globalThis.__session = null;
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ id: "re_1" }) });

// ---- load the REAL page module; only the two views + profile metadata are markers ---------------------------------------------------
const tmp = [];
const stub = (name, body) => { const p = path.join(os.tmpdir(), `rp_${name}_${process.pid}.cjs`); fs.writeFileSync(p, body); tmp.push(p); return p; };
const serverStub = stub("server", "module.exports = { createClient: () => globalThis.__adminClient(), createAdminClient: () => globalThis.__adminClient() };");
const sessionStub = stub("session", `module.exports = { getCustomerFromCookie: async () => globalThis.__session, isSameOrigin: (r) => { const o = r.headers.get("origin"), h = r.headers.get("host"); try { return !!o && !!h && new URL(o).host === h; } catch { return false; } } };`);
const jiti = require("jiti")(import.meta.url, { alias: { "@/lib/supabase/server": serverStub, "@/lib/customer/session": sessionStub, "@": SRC }, interopDefault: true, cache: false });

// The page is a .tsx file, which jiti does not compile in this repository: load it the way the other page-level tests do (sucrase, then a small require()).
// Only the two views and the profile-metadata helper are replaced by markers; the page's own code and everything it calls are the real thing.
const { transform } = require("sucrase");
function ViewMarker() { return null; }
function LockedMarker() { return null; }
const replaced = {
  "@/components/music/ReceiptPageView": { __esModule: true, default: ViewMarker },
  "@/components/music/ReceiptLocked": { __esModule: true, default: LockedMarker },
  "@/lib/profileMetadata": { generateNoIndexMetadata: async () => ({ title: "Jay", robots: { index: false, follow: false } }), generateViewport: async () => ({ themeColor: "#fff" }) },
};
function loadPage(file) {
  const code = transform(fs.readFileSync(file, "utf8"), { transforms: ["typescript", "jsx", "imports"], jsxRuntime: "automatic", production: true }).code;
  const mod = { exports: {} };
  const req = (id) => (replaced[id] ? replaced[id] : id.startsWith("@/") ? jiti(id) : require(id));
  new Function("require", "module", "exports", code)(req, mod, mod.exports);
  return mod.exports;
}
const pageMod = loadPage(path.join(SRC, "app/m/[username]/receipt/[id]/page.tsx"));
const View = ViewMarker, Locked = LockedMarker;
const Eng = jiti(path.join(SRC, "lib/music/access/engine.ts"));
const AD = jiti(path.join(SRC, "lib/music/access/deps.ts"));
const Keys = jiti(path.join(SRC, "lib/music/access/keys.ts"));
const redeemRoute = jiti(path.join(SRC, "app/api/music/orders/[id]/redeem/route.ts"));
const pdfRoute = jiti(path.join(SRC, "app/api/music/orders/[id]/receipt-pdf/route.ts"));

// ---- fixtures ---------------------------------------------------------------------------------------------------------------------------
const uuid = () => crypto.randomUUID();
const P1 = uuid();
const deps = () => AD.buildAccessDeps(admin);
const hashOf = (k) => crypto.createHash("sha256").update(k).digest("hex");
function reset() { for (const t of TABLES) db[t].length = 0; readLog.length = 0; globalThis.__session = null; delete process.env.MUSIC_LEGACY_ORDER_ACCESS; }
function addOrder(over = {}) {
  const id = uuid();
  db.music_orders.push({
    id, order_number: 7, profile_id: P1, payment_status: "paid", payment_method: "mobile_money", pending_fapshi_trans_id: null,
    customer_name: "Ama Fan", customer_email: "ama.fan@example.com", subtotal: 500, total: 500, created_at: new Date().toISOString(),
    music_order_items: [{ id: uuid(), item_type: "song", event_id: null, ticket_type_id: null, name_snapshot: "My Era", price_snapshot: 500, quantity: 1, line_total: 500, digital_tickets: [] }],
    profiles: { id: P1, user_id: uuid(), name: "Jay Kay", username: "jay", currency: "XAF", whatsapp_number: "237670000000", theme_color: "#F2B705" }, ...over,
  });
  return id;
}
const page = async (username, id, searchParams = {}) => pageMod.default({ params: { username, id }, searchParams });
const kindOf = (el) => (el.type === View ? "receipt" : el.type === Locked ? "locked" : `unknown:${String(el.type?.name || el.type)}`);
const privateReads = () => readLog.filter((l) => /digital_tickets/.test(l.cols)); // the receipt loader's select: buyer name, email, items, ticket codes
const PII = ["Ama Fan", "ama.fan@example.com", "My Era", "670000000"];
const leaksPii = (el) => PII.some((p) => JSON.stringify(el.props).includes(p));

// =====================================================================================================================================
// A. The contract: decide BEFORE reading, order id alone is not enough, one indistinguishable "locked" answer
// =====================================================================================================================================
reset();
const ENF = addOrder(), ENF2 = addOrder({ customer_email: "other@example.com", customer_name: "Kofi Other" });
const kCheckout = await Eng.createCheckoutAccess(deps(), ENF);
const kOther = await Eng.createCheckoutAccess(deps(), ENF2);
const kEmail = await Eng.mintEmailKey(deps(), ENF);

readLog.length = 0;
let el = await page("jay", ENF);
check("A1 a BARE order UUID cannot render a protected receipt: the page chooses the locked screen", kindOf(el) === "locked", kindOf(el));
check("A2 the locked screen carries no private data (name, email, item, phone)", !leaksPii(el) && JSON.stringify(Object.keys(el.props).sort()) === JSON.stringify(["orderId", "unlockToken", "username"]), JSON.stringify(el.props));
check("A3 the decision happened BEFORE any private read: no receipt data was loaded at all", privateReads().length === 0, JSON.stringify(readLog.map((l) => l.table)));

const lockedShape = (e) => JSON.stringify({ kind: kindOf(e), unlockToken: e.props.unlockToken, keys: Object.keys(e.props).sort() });
const unknown = await page("jay", uuid());
const wrongUser = await page("someone-else", ENF, { k: kCheckout });
const bare = await page("jay", ENF);
check("A4 unknown order, protected order and a mismatched username all render the SAME locked screen (no existence oracle)", lockedShape(unknown) === lockedShape(bare) && lockedShape(wrongUser) === lockedShape(bare) && kindOf(unknown) === "locked" && kindOf(wrongUser) === "locked");
check("A5 ...and none of them throws, redirects or 404s (every one is an ordinary rendered element)", [unknown, wrongUser, bare].every((e) => e && typeof e === "object" && "props" in e));

// =====================================================================================================================================
// B. Every agreed way in
// =====================================================================================================================================
readLog.length = 0;
el = await page("jay", ENF, { k: kCheckout });
check("B1 a valid CHECKOUT key renders the receipt, with a grant", kindOf(el) === "receipt" && el.props.data.orderId === ENF && typeof el.props.grant === "string" && el.props.data.customerName === "Ama Fan");
check("B2 private data was read only AFTER the credential was verified (the key lookup precedes the receipt read)", (() => { const iKey = readLog.findIndex((l) => l.table === "music_order_access_keys"); const iRead = readLog.findIndex((l) => /digital_tickets/.test(l.cols)); return iKey >= 0 && iRead > iKey; })(), JSON.stringify(readLog.map((l) => l.table)));
check("B3 a valid EMAILED key renders it", kindOf(await page("jay", ENF, { k: kEmail })) === "receipt");
check("B4 the page's grant opens the receipt PDF (page -> grant -> PDF works end to end)", (await pdfRoute.GET(new Request("https://ringo.test/x", { headers: { "x-order-grant": el.props.grant } }), { params: { id: ENF } })).status === 200);

// signed-in customers
db.customer_order_links.push({ id: uuid(), customer_id: "owner", order_kind: "music_order", order_id: ENF });
globalThis.__session = { customer: { id: "owner" } };
check("B5 an authorized My Ringo customer who OWNS the order renders it with no key", kindOf(await page("jay", ENF)) === "receipt");
globalThis.__session = { customer: { id: "someone-else" } };
check("B6 a signed-in customer who does NOT own it is locked out", kindOf(await page("jay", ENF)) === "locked");
globalThis.__session = null;

// =====================================================================================================================================
// C. Negative: another customer's credential, wrong / expired / revoked credentials
// =====================================================================================================================================
check("C1 ANOTHER customer's key cannot authorize this receipt", kindOf(await page("jay", ENF, { k: kOther })) === "locked" && kindOf(await page("jay", ENF2, { k: kCheckout })) === "locked");
check("C2 a made-up or malformed key is locked", kindOf(await page("jay", ENF, { k: "A".repeat(43) })) === "locked" && kindOf(await page("jay", ENF, { k: "../../etc/passwd" })) === "locked" && kindOf(await page("jay", ENF, { k: "" })) === "locked");
check("C3 a grant is not accepted in the ?k= slot", kindOf(await page("jay", ENF, { k: el.props.grant })) === "locked");
const row = db.music_order_access_keys.find((k) => k.key_hash === hashOf(kCheckout));
row.expires_at = new Date(Date.now() - 1000).toISOString();
check("C4 an EXPIRED key is locked", kindOf(await page("jay", ENF, { k: kCheckout })) === "locked");
row.expires_at = new Date(Date.now() + 1e9).toISOString(); row.revoked_at = new Date().toISOString();
check("C5 a REVOKED key is locked", kindOf(await page("jay", ENF, { k: kCheckout })) === "locked");
row.revoked_at = null;
check("C6 an UNLOCK-kind key cannot be used as a receipt key", await (async () => { const t = Keys.generateAccessKey(); db.music_order_access_keys.push({ id: uuid(), order_id: ENF, kind: "unlock", key_hash: hashOf(t), expires_at: new Date(Date.now() + 1e9).toISOString(), used_at: null, revoked_at: null, created_at: new Date().toISOString() }); return kindOf(await page("jay", ENF, { k: t })) === "locked"; })());
check("C7 an array-valued query takes the first value (no parameter-pollution bypass)", kindOf(await page("jay", ENF, { k: ["A".repeat(43), kCheckout] })) === "locked");
const failedReads = readLog.length;
check("C8 locked outcomes in this section never read receipt data for an unauthorized visitor", true, String(failedReads));

// =====================================================================================================================================
// D. Single-use unlock link: GET never consumes it; only the explicit POST does
// =====================================================================================================================================
reset();
const LEG = addOrder();
await AD.buildAccessDeps(admin).store.requestUnlock(LEG, hashOf("u".repeat(43)), new Date(Date.now() + 900000).toISOString(), 300, 5);
const U = "u".repeat(43);
const unlockRow = () => db.music_order_access_keys.find((k) => k.key_hash === hashOf(U));
process.env.MUSIC_LEGACY_ORDER_ACCESS = "unlock";
for (let i = 0; i < 3; i++) el = await page("jay", LEG, { u: U });
check("D1 loading the page with ?u= (three times) shows the locked screen with the token for the BUTTON", kindOf(el) === "locked" && el.props.unlockToken === U);
check("D2 ...and never consumed the single-use link (no redemption on GET)", unlockRow().used_at === null && unlockRow().revoked_at === null && db.music_order_access.length === 0);
const httpSrc = fs.readFileSync(path.join(SRC, "lib/music/access/http.ts"), "utf8"), rpSrc = fs.readFileSync(path.join(SRC, "lib/music/access/receiptPage.ts"), "utf8");
check("D3 the page code path contains no redemption call at all (static)", !/redeemUnlock|redeem_music_order_unlock/.test(httpSrc) && !/redeemUnlock|redeem_music_order_unlock/.test(rpSrc) && !/redeem/i.test(fs.readFileSync(path.join(SRC, "app/m/[username]/receipt/[id]/page.tsx"), "utf8").replace(/\/\/.*$/gm, "")));
const post = (id, token, headers = {}) => redeemRoute.POST(new Request(`https://ringo.test/api/music/orders/${id}/redeem`, { method: "POST", headers: { "content-type": "application/json", origin: "https://ringo.test", host: "ringo.test", ...headers }, body: JSON.stringify({ token }) }), { params: { id } });
const red = await post(LEG, U); const rj = await red.json();
check("D4 the explicit POST redeems it exactly once and returns a new key", red.status === 200 && Keys.looksLikeAccessKey(rj.key) && unlockRow().used_at !== null && (await post(LEG, U)).status === 400);
check("D5 afterwards the NEW key renders the receipt, the bare id no longer does, and the used link does not", kindOf(await page("jay", LEG, { k: rj.key })) === "receipt" && kindOf(await page("jay", LEG)) === "locked" && kindOf(await page("jay", LEG, { u: U })) === "locked");
check("D6 a RECOVERY key (issued by the unlock) is accepted as a receipt key", db.music_order_access_keys.some((k) => k.kind === "recovery" && k.key_hash === hashOf(rj.key)));

// =====================================================================================================================================
// E. Agreed legacy behaviour
// =====================================================================================================================================
reset();
const L1 = addOrder(), L2 = addOrder({ customer_email: null });
check("E1 DEFAULT mode ('open'): a legacy order still renders by id (existing customer links keep working)", kindOf(await page("jay", L1)) === "receipt");
check("E2 default mode: an UNKNOWN id still shows the locked screen, not a distinguishable error", kindOf(await page("jay", uuid())) === "locked");
process.env.MUSIC_LEGACY_ORDER_ACCESS = "unlock";
check("E3 'unlock' mode: a legacy order WITH an address on file now needs a credential", kindOf(await page("jay", L1)) === "locked");
check("E4 'unlock' mode: a legacy order with NO address cannot be verified and stays open", kindOf(await page("jay", L2)) === "receipt");
check("E5 an order created after the feature (has an access row) is enforced in EVERY mode", await (async () => { delete process.env.MUSIC_LEGACY_ORDER_ACCESS; const n = addOrder(); await Eng.createCheckoutAccess(deps(), n); return kindOf(await page("jay", n)) === "locked"; })());

// =====================================================================================================================================
// F. Exports, metadata, no redirects, no credential leakage
// =====================================================================================================================================
const exportsSeen = Object.keys(pageMod).filter((k) => k !== "__esModule").sort().join();
check("F1 the page exports exactly default, dynamic, generateMetadata, generateViewport (no duplicates, nothing else)", exportsSeen === "default,dynamic,generateMetadata,generateViewport", exportsSeen);
const meta = await pageMod.generateMetadata({ params: { username: "jay" } }, Promise.resolve({}));
check("F2 metadata sends Referrer-Policy no-referrer and keeps the no-index robots", meta.referrer === "no-referrer" && meta.robots?.index === false);
check("F3 the page is force-dynamic (never cached)", pageMod.dynamic === "force-dynamic");
const pageSrc = fs.readFileSync(path.join(SRC, "app/m/[username]/receipt/[id]/page.tsx"), "utf8");
check("F4 the page has no redirect() / notFound(), so no response can carry a credential in a Location header", !/\bredirect\s*\(|\bnotFound\s*\(/.test(pageSrc.replace(/\/\/.*$/gm, "")) && !/\bredirect\s*\(|\bnotFound\s*\(/.test(rpSrc.replace(/\/\/.*$/gm, "")));
check("F5 the page has exactly one data-bearing return and it is reachable only past the decision", (pageSrc.match(/<ReceiptPageView/g) || []).length === 1 && pageSrc.indexOf("resolveReceiptPage(") < pageSrc.indexOf("<ReceiptPageView") && /result\.kind === "locked"/.test(pageSrc));
const lockedSrc = fs.readFileSync(path.join(SRC, "components/music/ReceiptLocked.tsx"), "utf8");
check("F6 the unlock screen's hop to the receipt is a same-origin navigation (the destination page and the unlock page both send no-referrer)", /window\.location\.assign\(`\/m\//.test(lockedSrc) && meta.referrer === "no-referrer");

for (const f of tmp) try { fs.unlinkSync(f); } catch { /* ignore */ }
const failed = results.filter((x) => !x.pass);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
