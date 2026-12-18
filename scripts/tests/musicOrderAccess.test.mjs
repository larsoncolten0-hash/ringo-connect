// Music order ACCESS control, end to end through the REAL code: the real order-detail, purchased-audio, receipt-PDF, "email me an access
// link" and "redeem" route handlers, the real access store and email adapter, the real receipt-email builder and the real receipt-page
// authorizer. The order id must stop being a credential for any ENFORCED order, while legacy orders keep working.
//
// Stood in: the Supabase client (in-memory; its two RPCs mirror the SQL that musicOrderAccessSql.test.mjs runs for real in PGlite),
// storage, `fetch` (records the Resend request, never touches the network) and the customer session cookie. Never connects to Supabase,
// never reads .env.local.
//   Run:  node scripts/tests/musicOrderAccess.test.mjs
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { PAYMENT_RELIABILITY_FILES } from "./paymentReliabilityFiles.mjs"; // Payment Reliability project: its exact files are exempt

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const SRC = path.join(REPO, "src");
const results = [];
const check = (name, cond, detail = "") => { results.push({ name, pass: !!cond }); if (!cond) console.log("  FAIL:", name, "|", detail); };

process.env.RESEND_API_KEY = "re_test_key";
process.env.RESEND_FROM_EMAIL = "no-reply@ringo.test";
process.env.MUSIC_DELIVERY_TOKEN_SECRET = "access-test-secret-0123456789abcdef";
process.env.NEXT_PUBLIC_SITE_URL = "https://ringo.test";
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.MUSIC_LEGACY_ORDER_ACCESS;

// ---- in-memory Supabase stand-in ---------------------------------------------------------------------------------------------
const TABLES = ["music_orders", "music_order_items", "tracks", "customer_order_links", "email_delivery_logs", "email_suppressions", "events", "music_order_access", "music_order_access_keys"];
const db = Object.fromEntries(TABLES.map((t) => [t, []]));
const files = new Map();
const signedCalls = [];
const readLog = []; // { table, cols } for every select, so a test can prove what was (not) read
const get = (row, col) => col.split(".").reduce((o, k) => (o == null ? o : o[k]), row);
const clone = (v) => JSON.parse(JSON.stringify(v));
function query(table) {
  const st = { filters: [], mode: "select", values: null, upsert: null, returning: false };
  const rows = () => (db[table] || []).filter((r) => st.filters.every((f) => f(r)));
  const exec = async () => {
    if (st.mode === "update") { const hit = rows(); hit.forEach((r) => Object.assign(r, st.values)); return { data: st.returning ? clone(hit) : null, error: null }; }
    if (st.mode === "insert") { const list = Array.isArray(st.values) ? st.values : [st.values]; list.forEach((v) => db[table].push({ id: crypto.randomUUID(), created_at: new Date().toISOString(), revoked_at: null, used_at: null, ...v })); return { data: null, error: null }; }
    if (st.mode === "upsert") {
      for (const v of Array.isArray(st.values) ? st.values : [st.values]) {
        const exists = db[table].find((r) => r[st.upsert.onConflict] === v[st.upsert.onConflict]);
        if (!exists) db[table].push({ created_at: new Date().toISOString(), ...v }); else if (!st.upsert.ignoreDuplicates) Object.assign(exists, v);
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
    not(c, op, v) { st.filters.push((r) => !(op === "is" && v === null ? get(r, c) == null : false)); return api; },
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
const rpc = async (name, a) => {
  const now = Date.now(), iso = new Date().toISOString();
  const keys = db.music_order_access_keys;
  if (name === "request_music_order_unlock") {
    const mine = keys.filter((k) => k.order_id === a.p_order_id && k.kind === "unlock");
    if (mine.some((k) => now - Date.parse(k.created_at) < a.p_min_interval_seconds * 1000)) return { data: false, error: null };
    if (mine.filter((k) => now - Date.parse(k.created_at) < 86_400_000).length >= a.p_max_per_day) return { data: false, error: null };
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
const admin = {
  from: (t) => query(t), rpc,
  storage: { from: (bucket) => ({ createSignedUrl: async (p, ttl, o) => { signedCalls.push({ path: p, ttl, download: o?.download }); return files.has(p) ? { data: { signedUrl: `https://signed.test/${bucket}/${p}?ttl=${ttl}` }, error: null } : { data: null, error: { message: "nf" } }; } }) },
};
globalThis.__adminClient = () => admin;
globalThis.__session = null;
const fetchCalls = [];
globalThis.fetch = async (url, init) => { fetchCalls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null }); return { ok: true, status: 200, json: async () => ({ id: `re_${fetchCalls.length}` }) }; };

const serverStub = path.join(os.tmpdir(), `oa_server_${process.pid}.cjs`);
fs.writeFileSync(serverStub, "module.exports = { createClient: () => globalThis.__adminClient(), createAdminClient: () => globalThis.__adminClient() };");
const sessionStub = path.join(os.tmpdir(), `oa_session_${process.pid}.cjs`);
fs.writeFileSync(sessionStub, `module.exports = {
  getCustomerFromCookie: async () => globalThis.__session,
  isSameOrigin: (request) => { const o = request.headers.get("origin"); const h = request.headers.get("x-forwarded-host") || request.headers.get("host"); if (!o || !h) return false; try { return new URL(o).host === h; } catch { return false; } },
};`);
const jiti = require("jiti")(import.meta.url, { alias: { "@/lib/supabase/server": serverStub, "@/lib/customer/session": sessionStub, "@": SRC }, interopDefault: true, cache: false });
const Eng = jiti(path.join(SRC, "lib/music/access/engine.ts"));
const Keys = jiti(path.join(SRC, "lib/music/access/keys.ts"));
const AD = jiti(path.join(SRC, "lib/music/access/deps.ts"));
const Http = jiti(path.join(SRC, "lib/music/access/http.ts"));
const orderRoute = jiti(path.join(SRC, "app/api/music/orders/[id]/route.ts"));
const audioRoute = jiti(path.join(SRC, "app/api/music/tracks/[id]/audio/route.ts"));
const pdfRoute = jiti(path.join(SRC, "app/api/music/orders/[id]/receipt-pdf/route.ts"));
const unlockRoute = jiti(path.join(SRC, "app/api/music/orders/[id]/unlock/route.ts"));
const redeemRoute = jiti(path.join(SRC, "app/api/music/orders/[id]/redeem/route.ts"));
const { sendMusicOrderReceiptEmail } = jiti(path.join(SRC, "lib/email/sendMusicOrderReceipt.ts"));

// ---- fixtures ---------------------------------------------------------------------------------------------------------------------
const uuid = () => crypto.randomUUID();
const P1 = uuid(), TRACK = uuid();
const deps = () => AD.buildAccessDeps(admin);
function reset() {
  for (const t of TABLES) db[t].length = 0;
  files.clear(); signedCalls.length = 0; readLog.length = 0; fetchCalls.length = 0; globalThis.__session = null;
  delete process.env.MUSIC_LEGACY_ORDER_ACCESS;
  db.tracks.push({ id: TRACK, title: "My Era", profile_id: P1, release_id: null, protected_audio_path: "u1/a.mp3", download_enabled: true });
  files.set("u1/a.mp3", Buffer.alloc(16, 1));
}
function addOrder(over = {}) {
  const id = uuid();
  db.music_orders.push({
    id, order_number: 101, profile_id: P1, payment_status: "paid", payment_method: "mobile_money", pending_fapshi_trans_id: "FAPSHI-TX-SECRET", status: "completed",
    customer_name: "Ama Fan", customer_email: "Fan@Example.com", customer_phone: "670000000", subtotal: 500, total: 500, created_at: new Date().toISOString(),
    music_order_items: [{ id: uuid(), item_type: "song", track_id: TRACK, release_id: null, event_id: null, name_snapshot: "My Era", price_snapshot: 500, quantity: 1, line_total: 500, digital_tickets: [] }],
    profiles: { id: P1, user_id: uuid(), name: "Jay Kay", username: "jay", currency: "XAF", whatsapp_number: "237670000000", theme_color: "#F2B705", about_email: "jay@example.com" },
    ...over,
  });
  db.music_order_items.push({ id: uuid(), order_id: id, item_type: "song", track_id: TRACK, release_id: null });
  return id;
}
const R = (path_, headers = {}) => new Request(`https://ringo.test${path_}`, { headers });
const getOrder = (id, headers) => orderRoute.GET(R(`/api/music/orders/${id}`, headers), { params: { id } });
const getAudio = (orderId, headers) => audioRoute.GET(R(`/api/music/tracks/${TRACK}/audio?order=${orderId}`, headers), { params: { id: TRACK } });
const getPdf = (id, headers, qs = "") => pdfRoute.GET(R(`/api/music/orders/${id}/receipt-pdf${qs}`, headers), { params: { id } });
const post = (route, id, body, headers = {}) => route.POST(new Request(`https://ringo.test/api/music/orders/${id}/x`, { method: "POST", headers: { "content-type": "application/json", origin: "https://ringo.test", host: "ringo.test", ...headers }, body: JSON.stringify(body) }), { params: { id } });
const hashOf = (k) => crypto.createHash("sha256").update(k).digest("hex");

// =====================================================================================================================
// A. Credentials: random, hashed, expiring, revocable, order-bound
// =====================================================================================================================
reset();
const O1 = addOrder();
const key1 = await Eng.createCheckoutAccess(deps(), O1);
check("A1 checkout mints a random 256-bit key (43 url-safe chars)", Keys.looksLikeAccessKey(key1));
check("A2 only the SHA-256 hash is stored, never the key", db.music_order_access_keys.length === 1 && db.music_order_access_keys[0].key_hash === hashOf(key1) && !JSON.stringify(db).includes(key1));
check("A3 the order is now enforced and the key expires in ~180 days", db.music_order_access.some((a) => a.order_id === O1) && Math.abs(Date.parse(db.music_order_access_keys[0].expires_at) - (Date.now() + 180 * 86400000)) < 60000);
const key1b = await Eng.createCheckoutAccess(deps(), addOrder());
check("A4 keys are unpredictable (two orders, two unrelated keys)", key1b !== key1 && new Set([key1, key1b]).size === 2);
const secret = process.env.MUSIC_DELIVERY_TOKEN_SECRET;
const g = Keys.signAccessGrant(secret, O1, Date.now());
check("A5 a grant verifies for its order only", Keys.verifyAccessGrant(secret, O1, g, Date.now()) && !Keys.verifyAccessGrant(secret, uuid(), g, Date.now()));
check("A6 a grant expires (30 min) and cannot be tampered with or re-signed with another secret", !Keys.verifyAccessGrant(secret, O1, g, Date.now() + 31 * 60000) && !Keys.verifyAccessGrant(secret, O1, g.slice(0, -1) + (g.endsWith("A") ? "B" : "A"), Date.now()) && !Keys.verifyAccessGrant("x".repeat(32), O1, g, Date.now()));

// =====================================================================================================================
// B. GET /api/music/orders/[id]  (order detail + payment reference exposure)
// =====================================================================================================================
let r = await getOrder(O1);
let j = await r.json.call(r.clone());
readLog.length = 0; fetchCalls.length = 0;
const unknownRes = await getOrder(uuid());
check("B1 an ENFORCED order's id alone gets a 404 — byte-identical to the answer for an order that does not exist (no existence oracle)", r.status === 404 && unknownRes.status === 404 && JSON.stringify(j) === JSON.stringify(await unknownRes.json()) && j.error === "Order not found.", JSON.stringify(j));
readLog.length = 0; await getOrder(O1);
check("B1b the decision comes BEFORE the order is read: the unauthorized call read no order data at all", !readLog.some((l) => l.table === "music_orders" || l.table === "music_order_items"), JSON.stringify(readLog.map((l) => l.table)));
const payingOrder = addOrder({ payment_status: "pending" }); await Eng.createCheckoutAccess(deps(), payingOrder);
fetchCalls.length = 0; readLog.length = 0; await getOrder(payingOrder);
check("B1c an unauthorized caller cannot trigger the payment re-check or a delivery retry for someone else's order (no outbound call, no order read)", fetchCalls.length === 0 && !readLog.some((l) => l.table === "music_orders" && /digital_tickets/.test(l.cols)));
check("B2 private headers on every response", r.headers.get("cache-control") === "private, no-store" && r.headers.get("referrer-policy") === "no-referrer");
r = await getOrder(O1, { "x-order-key": key1 }); j = await r.json();
check("B3 with the checkout key: full detail", r.status === 200 && j.items?.length === 1 && j.items[0].name === "My Era" && j.artist_name === "Jay Kay");
check("B4 NO response ever contains the Fapshi transaction reference (with or without a key)", !JSON.stringify(j).includes("FAPSHI-TX-SECRET") && !JSON.stringify(await (await getOrder(O1)).json()).includes("FAPSHI-TX-SECRET") && !("pending_fapshi_trans_id" in j) && j.payment_pending === true);
check("B5 a wrong key / another order's key gets only the minimal view", !("items" in (await (await getOrder(O1, { "x-order-key": key1b })).json())) && !("items" in (await (await getOrder(O1, { "x-order-key": "A".repeat(43) })).json())));
const grantOk = Http.authorizeRequest ? (await Http.authorizeRequest(R(`/x`, { "x-order-key": key1 }), O1, deps())).grant : null;
check("B6 a grant minted after a valid key opens the order detail", !!grantOk && "items" in (await (await getOrder(O1, { "x-order-grant": grantOk })).json()));
const O1b = db.music_orders[1].id;
check("B7 a grant for one order never opens another", !("items" in (await (await getOrder(O1b, { "x-order-grant": grantOk })).json())));

// signed-in owner
db.customer_order_links.push({ id: uuid(), customer_id: "cust-1", order_kind: "music_order", order_id: O1 });
globalThis.__session = { customer: { id: "cust-2", email: "x@y.com" } };
check("B8 a signed-in customer who does NOT own the order gets the minimal view", !("items" in (await (await getOrder(O1)).json())));
globalThis.__session = { customer: { id: "cust-1", email: "x@y.com" } };
check("B9 the signed-in OWNER gets full detail without any key", "items" in (await (await getOrder(O1)).json()));
globalThis.__session = null;

// revoked / expired
const rowK = db.music_order_access_keys.find((k) => k.key_hash === hashOf(key1));
rowK.expires_at = new Date(Date.now() - 1000).toISOString();
check("B10 an expired key is refused", !("items" in (await (await getOrder(O1, { "x-order-key": key1 })).json())));
rowK.expires_at = new Date(Date.now() + 1e9).toISOString(); rowK.revoked_at = new Date().toISOString();
check("B11 a revoked key is refused", !("items" in (await (await getOrder(O1, { "x-order-key": key1 })).json())));
rowK.revoked_at = null;
check("B12 the key works again once restored (the refusals were about the key, not a broken route)", "items" in (await (await getOrder(O1, { "x-order-key": key1 })).json()));

// legacy orders
const LEG = addOrder();
j = await (await getOrder(LEG)).json();
check("B13 a LEGACY order (no access row) still opens by id in the default 'open' mode — existing links keep working", "items" in j && !("pending_fapshi_trans_id" in j));
process.env.MUSIC_LEGACY_ORDER_ACCESS = "unlock";
check("B14 in 'unlock' mode a legacy order WITH an address on file now needs a credential", !("items" in (await (await getOrder(LEG)).json())));
const LEG_NOMAIL = addOrder({ customer_email: null });
check("B15 in 'unlock' mode a legacy order with NO address stays open (it cannot be verified)", "items" in (await (await getOrder(LEG_NOMAIL)).json()));
delete process.env.MUSIC_LEGACY_ORDER_ACCESS;

// =====================================================================================================================
// C. Purchased audio
// =====================================================================================================================
reset();
const A1 = addOrder(); const aKey = await Eng.createCheckoutAccess(deps(), A1);
const A2 = addOrder(); const bKey = await Eng.createCheckoutAccess(deps(), A2);
const refusal = async (res) => ({ s: res.status, b: await res.json() });
let a = await refusal(await getAudio(A1));
check("C1 enforced order: the order id + a public track id are NOT enough to get the song", a.s === 403 && a.b.error === "No verified purchase found for this track." && signedCalls.length === 0, JSON.stringify(a));
a = await refusal(await getAudio(A1, { "x-order-key": bKey }));
check("C2 another customer's key is refused with the same message (and no signed URL was created)", a.s === 403 && a.b.error === "No verified purchase found for this track." && signedCalls.length === 0);
let ok = await getAudio(A1, { "x-order-key": aKey });
check("C3 the buyer's key: 200 with a 10-minute signed URL and private headers", ok.status === 200 && (await ok.json()).expiresIn === 600 && ok.headers.get("cache-control") === "private, no-store" && signedCalls.length === 1);
const grant = (await Http.authorizeRequest(R("/x", { "x-order-key": aKey }), A1, deps())).grant;
check("C4 a grant works too", (await getAudio(A1, { "x-order-grant": grant })).status === 200);
check("C5 a grant for A1 does not unlock A2", (await getAudio(A2, { "x-order-grant": grant })).status === 403);
db.customer_order_links.push({ id: uuid(), customer_id: "cust-1", order_kind: "music_order", order_id: A1 });
globalThis.__session = { customer: { id: "cust-1" } };
check("C6 My Ringo: the signed-in owner plays without any key (cookie session)", (await getAudio(A1)).status === 200);
globalThis.__session = { customer: { id: "cust-9" } };
check("C7 a different signed-in customer is refused", (await getAudio(A1)).status === 403);
globalThis.__session = null;
check("C8 a malformed order reference is refused, not an error page", (await getAudio("not-a-uuid")).status === 403);
db.tracks[0].download_enabled = true;
const unpaid = addOrder({ payment_status: "pending" }); const uKey = await Eng.createCheckoutAccess(deps(), unpaid);
check("C9 a valid key on an UNPAID order still gets nothing (payment check is unchanged)", (await getAudio(unpaid, { "x-order-key": uKey })).status === 403);
const LA = addOrder();
check("C10 a LEGACY order still plays by id in the default mode (unchanged behaviour)", (await getAudio(LA)).status === 200);

// =====================================================================================================================
// D. Receipt PDF
// =====================================================================================================================
reset();
const P_ = addOrder(); const pKey = await Eng.createCheckoutAccess(deps(), P_);
let pr = await getPdf(P_);
const missing = await getPdf(uuid());
check("D1 enforced order: no credential -> 404 with the SAME body as an order that does not exist", pr.status === 404 && missing.status === 404 && JSON.stringify(await pr.json()) === JSON.stringify(await missing.json()));
readLog.length = 0; await getPdf(P_);
check("D1b the PDF decision comes BEFORE any receipt read: an unauthorized request loads no buyer data", !readLog.some((l) => /digital_tickets/.test(l.cols) || l.table === "music_orders"), JSON.stringify(readLog.map((l) => l.table)));
pr = await getPdf(P_, {}, `?k=${pKey}`);
check("D2 with the emailed/checkout key in the link: a real PDF with private headers", pr.status === 200 && pr.headers.get("content-type") === "application/pdf" && pr.headers.get("cache-control") === "private, no-store" && pr.headers.get("referrer-policy") === "no-referrer" && (await pr.arrayBuffer()).byteLength > 500);
check("D3 the header form works too, a wrong key does not", (await getPdf(P_, { "x-order-key": pKey })).status === 200 && (await getPdf(P_, {}, `?k=${"B".repeat(43)}`)).status === 404);
const gP = (await Http.authorizeRequest(R("/x", { "x-order-key": pKey }), P_, deps())).grant;
check("D4 a grant works (this is how the receipt page's own Download PDF button authorises)", (await getPdf(P_, { "x-order-grant": gP })).status === 200);

// =====================================================================================================================
// E. "Email me an access link" and redeeming it (legacy-order recovery)
// =====================================================================================================================
reset();
const L = addOrder(); // legacy
const unlock = (id, body = {}, headers = {}) => post(unlockRoute, id, body, headers);
let u = await unlock(L, { locale: "fr", email: "attacker@evil.test" }, { origin: "https://evil.test" });
check("E1 cross-site request refused (cannot make a visitor's browser trigger emails)", u.status === 403 && fetchCalls.length === 0);
const bodyFor = async (id, body) => JSON.stringify(await (await unlock(id, body)).json());
const generic = await bodyFor(uuid(), {});
check("E2 an unknown order, an unpaid order and one with no address all answer exactly like a real one", generic === '{"ok":true}'
  && (await bodyFor(addOrder({ payment_status: "pending" }), {})) === generic && (await bodyFor(addOrder({ customer_email: null }), {})) === generic && fetchCalls.length === 0);
const real = await unlock(L, { locale: "fr", email: "attacker@evil.test", to: "attacker@evil.test" });
check("E3 a real request answers the same neutral body and sends exactly one email", JSON.stringify(await real.json()) === generic && fetchCalls.length === 1);
const mail = fetchCalls[0].body;
check("E4 it went ONLY to the address on the order, in French, never to the one in the request", JSON.stringify(mail.to) === JSON.stringify(["fan@example.com"]) && mail.subject.startsWith("Accédez à votre achat") && !JSON.stringify(fetchCalls[0]).includes("attacker@evil.test"));
const m = /\/m\/jay\/receipt\/([0-9a-f-]{36})\?u=([A-Za-z0-9_-]{43})/.exec(mail.html);
const unlockToken = m?.[2];
check("E5 the link is order-specific, carries a random single-use token, and only its hash is stored", m?.[1] === L && !!unlockToken && db.music_order_access_keys.some((k) => k.kind === "unlock" && k.key_hash === hashOf(unlockToken)) && !JSON.stringify(db).includes(unlockToken));
await unlock(L);
check("E6 a second request inside 5 minutes sends nothing and answers the same", fetchCalls.length === 1);
db.music_order_access_keys.filter((k) => k.kind === "unlock").forEach((k) => { k.created_at = new Date(Date.now() - 6 * 60000).toISOString(); });
await unlock(L);
check("E7 after the interval a new link is sent and the previous unused link is retired", fetchCalls.length === 2 && db.music_order_access_keys.find((k) => k.key_hash === hashOf(unlockToken)).revoked_at);
const tok2 = /\?u=([A-Za-z0-9_-]{43})/.exec(fetchCalls[1].body.html)[1];
for (let i = 0; i < 6; i++) { db.music_order_access_keys.filter((k) => k.kind === "unlock").forEach((k) => { k.created_at = new Date(Date.now() - (6 + i) * 60000).toISOString(); }); await unlock(L); }
check("E8 at most 5 links per order per day", db.music_order_access_keys.filter((k) => k.kind === "unlock").length <= 5, String(db.music_order_access_keys.filter((k) => k.kind === "unlock").length));

// redeem
const redeem = (id, token, headers) => post(redeemRoute, id, { token }, headers);
check("E9 a revoked (superseded) link is refused", (await redeem(L, unlockToken)).status === 400);
const live = db.music_order_access_keys.filter((k) => k.kind === "unlock" && !k.revoked_at && !k.used_at).pop();
// the freshest live token: re-create deterministically by requesting once more after the interval
db.music_order_access_keys.filter((k) => k.kind === "unlock").forEach((k) => { k.created_at = new Date(Date.now() - 30 * 3600000).toISOString(); });
fetchCalls.length = 0; await unlock(L);
const tok3 = /\?u=([A-Za-z0-9_-]{43})/.exec(fetchCalls[0].body.html)[1];
const pageLegacy = await Http.authorizeReceiptPage(L, { k: undefined }, deps());
check("E10 BEFORE redeeming, the order is still legacy-open", pageLegacy.kind === "granted");
const other = addOrder();
check("E11 an unlock token for ONE order cannot be redeemed against another (and is not consumed by the attempt)", (await redeem(other, tok3)).status === 400 && !db.music_order_access_keys.find((k) => k.key_hash === hashOf(tok3)).used_at);
check("E12 the page authorizer never consumes the token (GET is safe from email scanners)", (await Http.authorizeReceiptPage(L, { k: tok3 }, deps())).kind !== "redirect" && !db.music_order_access_keys.find((k) => k.key_hash === hashOf(tok3)).used_at);
check("E13 cross-site redeem refused", (await redeem(L, tok3, { origin: "https://evil.test" })).status === 403);
const emailKeyOld = await Eng.mintEmailKey(deps(), L);
const redeemed = await redeem(L, tok3); const rj = await redeemed.json();
check("E14 a valid redeem returns a NEW random key with private headers", redeemed.status === 200 && Keys.looksLikeAccessKey(rj.key) && redeemed.headers.get("cache-control") === "private, no-store");
check("E15 the token is single use", (await redeem(L, tok3)).status === 400);
check("E16 redeeming ENFORCED the legacy order: the bare id no longer opens it", !("items" in (await (await getOrder(L)).json())) && db.music_order_access.some((x) => x.order_id === L));
check("E17 every older key for the order was retired (the emailed key from before the unlock is dead)", !("items" in (await (await getOrder(L, { "x-order-key": emailKeyOld })).json())));
check("E18 the new key opens it, and an expired token is refused", "items" in (await (await getOrder(L, { "x-order-key": rj.key })).json()));
db.music_order_access_keys.filter((k) => k.kind === "unlock").forEach((k) => { k.used_at = null; k.revoked_at = null; k.expires_at = new Date(Date.now() - 1000).toISOString(); });
check("E19 an expired unlock link is refused", (await redeem(L, tok3)).status === 400 && (await redeem(L, tok2)).status === 400);

// =====================================================================================================================
// F. The receipt EMAIL carries a credential, and the page authorizer honours it
// =====================================================================================================================
reset();
const F = addOrder({ receipt_email_sent_at: null });
await Eng.createCheckoutAccess(deps(), F);
fetchCalls.length = 0;
await sendMusicOrderReceiptEmail(admin, F);
const html = fetchCalls[0]?.body?.html || "";
const fk = /receipt\/[0-9a-f-]{36}\?k=([A-Za-z0-9_-]{43})/.exec(html)?.[1];
const pk = /receipt-pdf\?k=([A-Za-z0-9_-]{43})/.exec(html)?.[1];
check("F1 the receipt email's two links both carry a random key", !!fk && fk === pk);
check("F2 that key is stored only as a hash, kind 'email', and opens the receipt page + order", db.music_order_access_keys.some((k) => k.kind === "email" && k.key_hash === hashOf(fk)) && !JSON.stringify(db).includes(fk) && (await Http.authorizeReceiptPage(F, { k: fk }, deps())).kind === "granted");
check("F3 the page without a key is locked for this enforced order, and a wrong key is locked", (await Http.authorizeReceiptPage(F, {}, deps())).kind === "locked" && (await Http.authorizeReceiptPage(F, { k: "C".repeat(43) }, deps())).kind === "locked");
const pg = await Http.authorizeReceiptPage(F, { k: fk }, deps());
check("F4 a granted page gets a grant that opens its follow-up PDF call", (await getPdf(F, { "x-order-grant": pg.grant })).status === 200);
globalThis.__session = { customer: { id: "owner" } }; db.customer_order_links.push({ id: uuid(), customer_id: "owner", order_kind: "music_order", order_id: F });
check("F5 a signed-in owner opens the page with no key", (await Http.authorizeReceiptPage(F, {}, deps())).kind === "granted");
globalThis.__session = null;

// =====================================================================================================================
// G. Fail closed + untouched surfaces
// =====================================================================================================================
const broken = { ...deps(), store: { ...deps().store, isEnforced: async () => { throw new Error("db down"); } } };
const origErr = console.error; console.error = () => {};
const failClosed = await Http.authorizeRequest(R("/x"), F, broken);
console.error = origErr;
check("G1 if the credential check itself errors, access is DENIED (never assumed legacy)", failClosed.ok === false);
const dormant = { ...deps(), store: { ...deps().store, isEnforced: async () => false } };
check("G2 with the tables not installed yet (store reports nothing enforced) legacy behaviour is preserved", (await Eng.authorizeOrderAccess(dormant, F, {})).via === "legacy_open");
const ticketPage = fs.readFileSync(path.join(SRC, "app/m/[username]/ticket-pass/[code]/page.tsx"), "utf8");
check("G3 ticket passes are untouched: still reachable by their public code, no access module involved", !/music\/access/.test(ticketPage));
const payRoutes = ["pay/route.ts", "pay-status/route.ts"].map((f) => fs.readFileSync(path.join(SRC, "app/api/music/orders/[id]", f), "utf8"));
check("G4 payment initiation / status routes still need only the order id (they expose status only, no order data)", payRoutes.every((s) => !/music\/access/.test(s)));
const startSrc = fs.readFileSync(path.join(SRC, "lib/music/pay/start.ts"), "utf8"); // the route is a thin wrapper now; its answers are built in start.ts
check("G5 the pay route never returns the Fapshi transaction id (a code and a boolean \"started\" only)", /NextResponse\.json\(out\.body/.test(payRoutes[0]) && /res\(200, "started", \{ started: true \}\)/.test(startSrc) && !/transId/.test(payRoutes[0].replace(/\/\/.*$/gm, "")) && !/body: \{[^}]*transId/.test(startSrc) && !/data\.transId/.test(fs.readFileSync(path.join(SRC, "components/music/MusicStorePage.tsx"), "utf8")));

for (const f of [serverStub, sessionStub]) try { fs.unlinkSync(f); } catch { /* ignore */ }
const failed = results.filter((x) => !x.pass);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
