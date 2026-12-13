// Music delivery, END TO END through the REAL code paths: the production store and entitlement query (src/lib/music/delivery/deps.ts), the real email adapter (src/lib/email/provider.ts, so the
// Resend request body is what actually goes on the wire), the real secure-download route and the real customer resend route.
//
// What is stood in: the Supabase client (an in-memory fake with just the query shapes these modules use; its two RPCs mirror the SQL that musicDeliverySql.test.mjs runs for real in PGlite),
// storage (an in-memory bucket), `fetch` (records the Resend request, never touches the network) and the customer session cookie.
// It never connects to Supabase or any real service and never reads .env.local.
//   Run:  node scripts/tests/musicDeliveryIntegration.test.mjs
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
const check = (name, cond, detail = "") => {
  results.push({ name, pass: !!cond });
  if (!cond) console.log("  FAIL:", name, "|", detail);
};

// ---- environment for the real modules (test values only) -------------------------------------------------------------
process.env.RESEND_API_KEY = "re_test_key";
process.env.RESEND_FROM_EMAIL = "no-reply@ringo.test";
process.env.MUSIC_DELIVERY_TOKEN_SECRET = "integration-test-secret-0123456789";
process.env.NEXT_PUBLIC_SITE_URL = "https://ringo.test";
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

// ---- in-memory Supabase stand-in ------------------------------------------------------------------------------------
const db = { music_delivery_emails: [], music_orders: [], tracks: [], customer_order_links: [], email_delivery_logs: [], email_suppressions: [] };
const files = new Map(); // storage path -> Buffer
const storageCalls = { signed: [], downloads: [], lists: [] };
const get = (row, col) => col.split(".").reduce((o, k) => (o == null ? o : o[k]), row);
const clone = (v) => JSON.parse(JSON.stringify(v));

function query(table) {
  const st = { filters: [], order: null, limit: null, mode: "select", values: null, upsert: null, returning: false };
  const rows = () => {
    let r = (db[table] || []).filter((row) => st.filters.every((f) => f(row)));
    if (st.order) r = [...r].sort((a, b) => (a[st.order[0]] > b[st.order[0]] ? 1 : -1) * (st.order[1] ? 1 : -1));
    return st.limit ? r.slice(0, st.limit) : r;
  };
  const exec = async () => {
    if (st.mode === "update") { const hit = rows(); hit.forEach((r) => Object.assign(r, st.values)); return { data: st.returning ? clone(hit) : null, error: null }; }
    if (st.mode === "insert") { const list = Array.isArray(st.values) ? st.values : [st.values]; list.forEach((v) => db[table].push({ id: crypto.randomUUID(), ...v })); return { data: null, error: null }; }
    if (st.mode === "upsert") {
      const list = Array.isArray(st.values) ? st.values : [st.values];
      for (const v of list) {
        const key = st.upsert.onConflict;
        const exists = db[table].find((r) => r[key] === v[key]);
        if (!exists) db[table].push({ id: crypto.randomUUID(), attempts: 0, attempts_floor: 0, next_attempt_at: new Date().toISOString(), token_version: 1, token_hash: null, token_expires_at: null, sent_at: null, ...v });
        else if (!st.upsert.ignoreDuplicates) Object.assign(exists, v);
      }
      return { data: null, error: null };
    }
    return { data: clone(rows()), error: null };
  };
  const api = {
    select() { if (st.mode === "update") st.returning = true; return api; },
    eq(c, v) { st.filters.push((r) => get(r, c) === v); return api; },
    in(c, vs) { st.filters.push((r) => vs.includes(get(r, c))); return api; },
    lte(c, v) { st.filters.push((r) => new Date(get(r, c)) <= new Date(v)); return api; },
    lt(c, v) { st.filters.push((r) => new Date(get(r, c)) < new Date(v)); return api; },
    order(c, o) { st.order = [c, o?.ascending !== false]; return api; },
    limit(n) { st.limit = n; return api; },
    update(v) { st.mode = "update"; st.values = v; return api; },
    insert(v) { st.mode = "insert"; st.values = v; return api; },
    upsert(v, o) { st.mode = "upsert"; st.values = v; st.upsert = o || {}; return api; },
    maybeSingle: async () => { const r = await exec(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error }; },
    single: async () => api.maybeSingle(),
    then: (res, rej) => exec().then(res, rej),
  };
  return api;
}
// The two RPCs mirror claim_music_delivery / restart_music_delivery (verified for real in musicDeliverySql.test.mjs).
const rpc = async (name, a) => {
  const row = db.music_delivery_emails.find((r) => r.order_id === a.p_order_id);
  const now = Date.now();
  if (name === "claim_music_delivery") {
    if (!row) return { data: [], error: null };
    const due = ["pending", "failed"].includes(row.status) && new Date(row.next_attempt_at).getTime() <= now;
    const stale = row.status === "sending" && new Date(row.claimed_at).getTime() < now - a.p_lease_seconds * 1000;
    if (!due && !stale) return { data: [], error: null };
    Object.assign(row, { status: "sending", claimed_at: new Date().toISOString(), attempts: row.attempts + 1 });
    return { data: [clone(row)], error: null };
  }
  if (name === "restart_music_delivery") {
    const cut = now - a.p_cooldown_seconds * 1000;
    if (!row || !["sent", "failed", "abandoned"].includes(row.status) || (row.last_resend_at && new Date(row.last_resend_at).getTime() >= cut) || (row.sent_at && new Date(row.sent_at).getTime() >= cut)) return { data: [], error: null };
    Object.assign(row, { status: "pending", attempts_floor: row.attempts, next_attempt_at: new Date().toISOString(), claimed_at: null, token_version: row.token_version + 1, token_hash: null, token_expires_at: null, resend_count: (row.resend_count || 0) + 1, last_resend_at: new Date().toISOString(), last_error: null });
    return { data: [clone(row)], error: null };
  }
  return { data: null, error: { message: "unknown rpc" } };
};
const admin = {
  from: (t) => query(t),
  rpc,
  storage: {
    from: (bucket) => ({
      list: async (dir, o) => { storageCalls.lists.push([bucket, dir, o?.search]); const name = o?.search; const f = [...files].find(([p]) => p === `${dir}/${name}` || p === name); return { data: f ? [{ name, metadata: { size: f[1].length } }] : [], error: null }; },
      download: async (p) => { storageCalls.downloads.push([bucket, p]); const b = files.get(p); return b ? { data: { arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }, error: null } : { data: null, error: { message: "not found" } }; },
      createSignedUrl: async (p, ttl, o) => { storageCalls.signed.push({ bucket, path: p, ttl, download: o?.download }); return files.has(p) ? { data: { signedUrl: `https://signed.test/${bucket}/${p}?ttl=${ttl}&t=SIG` }, error: null } : { data: null, error: { message: "not found" } }; },
    }),
  },
};
globalThis.__adminClient = () => admin;
globalThis.__session = null;

// fetch: record the Resend request, answer like Resend does
const fetchCalls = [];
let fetchMode = "ok";
globalThis.fetch = async (url, init) => {
  fetchCalls.push({ url: String(url), headers: init?.headers || {}, body: init?.body ? JSON.parse(init.body) : null });
  if (fetchMode === "fail500") return { ok: false, status: 500, json: async () => ({ message: "boom" }) };
  return { ok: true, status: 200, json: async () => ({ id: `re_${fetchCalls.length}` }) };
};

// ---- load the REAL modules with only the Supabase client and the customer cookie stubbed -----------------------------------
const serverStub = path.join(os.tmpdir(), `md_server_${process.pid}.cjs`);
fs.writeFileSync(serverStub, "module.exports = { createClient: () => globalThis.__adminClient(), createAdminClient: () => globalThis.__adminClient() };");
const sessionStub = path.join(os.tmpdir(), `md_session_${process.pid}.cjs`);
fs.writeFileSync(sessionStub, `module.exports = {
  getCustomerFromCookie: async () => globalThis.__session,
  isSameOrigin: (request) => { const o = request.headers.get("origin"); const h = request.headers.get("x-forwarded-host") || request.headers.get("host"); if (!o || !h) return false; try { return new URL(o).host === h; } catch { return false; } },
};`);
const jiti = require("jiti")(import.meta.url, { alias: { "@/lib/supabase/server": serverStub, "@/lib/customer/session": sessionStub, "@": SRC }, interopDefault: true, cache: false });
const E = jiti(path.join(SRC, "lib/music/delivery/engine.ts"));
const D = jiti(path.join(SRC, "lib/music/delivery/deps.ts"));
const Tk = jiti(path.join(SRC, "lib/music/delivery/token.ts"));
const download = jiti(path.join(SRC, "app/api/music/delivery/[token]/[trackId]/route.ts"));
const resend = jiti(path.join(SRC, "app/api/customer/music/resend/route.ts"));

// ---- fixtures ------------------------------------------------------------------------------------------------------------------
const uuid = () => crypto.randomUUID();
const P1 = uuid(), P2 = uuid();
const T = { A: uuid(), B: uuid(), R1: uuid(), R2: uuid(), FOREIGN: uuid(), NOFILE: uuid(), NODL: uuid() };
const REL = uuid();
const bytes = (n, seed) => Buffer.alloc(n, seed);
const track = (id, over) => ({ id, title: over.title, artist_name: "Jay Kay", profile_id: P1, release_id: null, sort_order: 0, download_enabled: true, protected_audio_path: `u1/${id}.mp3`, preview_audio_url: "https://public.test/preview.mp3", ...over });
function reset() {
  for (const k of Object.keys(db)) db[k].length = 0;
  files.clear(); fetchCalls.length = 0; storageCalls.signed.length = 0; storageCalls.downloads.length = 0; storageCalls.lists.length = 0; fetchMode = "ok"; globalThis.__session = null;
  db.tracks.push(
    track(T.A, { title: "My Era" }), track(T.B, { title: "Not In This Order" }),
    track(T.R1, { title: "Rel One", release_id: REL, sort_order: 1 }), track(T.R2, { title: "Rel Two", release_id: REL, sort_order: 2 }),
    track(T.FOREIGN, { title: "Other Artist Track", release_id: REL, sort_order: 3, profile_id: P2 }),
    track(T.NOFILE, { title: "Preview Only", release_id: REL, sort_order: 4, protected_audio_path: null }),
    track(T.NODL, { title: "No Download", release_id: REL, sort_order: 5, download_enabled: false })
  );
  for (const t of db.tracks) if (t.protected_audio_path) files.set(t.protected_audio_path, bytes(2048, t.title.charCodeAt(0)));
}
function addOrder(over = {}) {
  const id = uuid();
  db.music_orders.push({ id, profile_id: P1, payment_status: "paid", customer_email: "Fan@Example.com", pending_fapshi_trans_id: "tx1", payment_method: "mobile_money", total: 1000,
    profiles: { name: "Jay Kay", username: "jay", about_email: "jay@example.com" },
    music_order_items: [{ item_type: "song", track_id: T.A, release_id: null }, { item_type: "release", track_id: null, release_id: REL }, { item_type: "merch", track_id: null, release_id: null }], ...over });
  return id;
}
const tokenFor = (orderId) => { const r = db.music_delivery_emails.find((x) => x.order_id === orderId); return Tk.deriveDeliveryToken(process.env.MUSIC_DELIVERY_TOKEN_SECRET, r.id, r.token_version); };
const getDl = (token, trackId) => download.GET(new Request("https://ringo.test/x"), { params: { token, trackId } });
const post = (body, headers = {}) => resend.POST(new Request("https://ringo.test/api/customer/music/resend", { method: "POST", headers: { "content-type": "application/json", origin: "https://ringo.test", host: "ringo.test", ...headers }, body: JSON.stringify(body) }));

// =====================================================================================================================
// A. The real delivery path: checkout -> verified payment -> send, through the real store and the real Resend adapter
// =====================================================================================================================
reset();
const O1 = addOrder();
const deps = D.buildDeliveryDeps(admin);
await E.registerDeliveryAtCheckout(deps, O1, "Fan@Example.com", "fr");
let row = db.music_delivery_emails[0];
check("A1 checkout: the real store inserts an awaiting_payment row with the lower-cased address and locale", row && row.status === "awaiting_payment" && row.recipient_email === "fan@example.com" && row.locale === "fr");
await E.registerDeliveryAtCheckout(deps, O1, "other@example.com", "en");
check("A2 checkout twice: still one row, address never overwritten", db.music_delivery_emails.length === 1 && db.music_delivery_emails[0].recipient_email === "fan@example.com");

check("A3 before payment verification the real claim refuses it and nothing is sent or read", (await E.processDelivery(deps, O1)) === "not_claimed" && fetchCalls.length === 0 && storageCalls.downloads.length === 0);
check("A4 activation after verified payment", (await E.activateVerifiedDelivery(deps, O1)) === "activated" && db.music_delivery_emails[0].status === "pending");

check("A5 delivery completes: sent", (await E.processDelivery(deps, O1)) === "sent");
row = db.music_delivery_emails[0];
check("A6 row is sent with attempts 1, an attachment mode, a provider id, and a stored token HASH (not the token)", row.status === "sent" && row.attempts === 1 && row.attachment_mode === "attached" && /^re_/.test(row.provider_message_id) && /^[0-9a-f]{64}$/.test(row.token_hash) && row.token_hash !== tokenFor(O1));
check("A7 token expiry is ~30 days out", Math.abs(new Date(row.token_expires_at).getTime() - (Date.now() + 30 * 86400000)) < 60000);

check("A8 exactly one provider request was made", fetchCalls.length === 1 && fetchCalls[0].url === "https://api.resend.com/emails");
const req = fetchCalls[0];
check("A9 request: authenticated, correct sender, one recipient (the stored address), French subject", req.headers.Authorization === "Bearer re_test_key" && req.body.from === "no-reply@ringo.test" && JSON.stringify(req.body.to) === JSON.stringify(["fan@example.com"]) && req.body.subject.startsWith("Votre achat musical est prêt"), JSON.stringify(req.body.to) + req.body.subject);
check("A10 request: replies go to the artist", req.body.reply_to === "jay@example.com");
const atts = req.body.attachments || [];
check("A11 attachments are exactly the three downloadable purchased FULL files (song + two release tracks)", atts.length === 3 && atts.map((a) => a.filename).sort().join("|") === ["Jay Kay - My Era.mp3", "Jay Kay - Rel One.mp3", "Jay Kay - Rel Two.mp3"].sort().join("|"), atts.map((a) => a.filename).join("|"));
check("A12 attachment bytes are the ORIGINAL stored files (base64 round trip)", atts.every((a) => { const t = db.tracks.find((x) => `Jay Kay - ${x.title}.mp3` === a.filename); return Buffer.from(a.content, "base64").equals(files.get(t.protected_audio_path)); }));
check("A13 excluded: a different artist's track inside the release, a track with no full file, a track with downloads disabled", !atts.some((a) => /Other Artist|Preview Only|No Download|Not In This Order/.test(a.filename)));
check("A14 storage: only protected full files were downloaded (never a preview URL)", storageCalls.downloads.length === 3 && storageCalls.downloads.every(([b, p]) => b === "protected-audio" && /^u1\/.+\.mp3$/.test(p)));
check("A15 Idempotency-Key is per delivery row and version", req.headers["Idempotency-Key"] === `music-delivery-${row.id}-v1`);
check("A16 email body: three secure links, none containing the order id, storage path or a signed URL", (req.body.html.match(/\/api\/music\/delivery\/[A-Za-z0-9_-]{43}\//g) || []).length >= 3 && !req.body.html.includes(O1) && !/protected-audio|u1\/|signed\.test|supabase/i.test(req.body.html));
check("A17 delivery was logged by the shared email log, as a music_delivery send", db.email_delivery_logs.some((l) => l.email_type === "music_delivery" && l.resource_id === O1 && l.status === "sent"));
check("A18 re-triggers (poll, cron, duplicate confirmation) send nothing more", (await E.processDelivery(deps, O1)) === "not_claimed" && (await E.retryDelivery(deps, O1)) === "done" && fetchCalls.length === 1);

// ---- retry after a provider failure through the real adapter ------------------------------------------------------------------
reset();
const O2 = addOrder();
await E.registerDeliveryAtCheckout(deps, O2, "fan@example.com", "en"); await E.activateVerifiedDelivery(deps, O2);
fetchMode = "fail500";
const origErr = console.error; console.error = () => {};
const firstAttempt = await E.processDelivery(deps, O2);
console.error = origErr;
const afterFail = db.music_delivery_emails[0];
check("A19 provider outage: recorded as failed with an error, a retry time, and the SAME order untouched", firstAttempt === "failed" && afterFail.status === "failed" && /boom|provider/.test(afterFail.last_error) && new Date(afterFail.next_attempt_at) > new Date() && db.music_orders.length === 1 && db.music_delivery_emails.length === 1);
check("A20 the adapter retried inside the call with ONE idempotency key (no second email possible at the provider)", new Set(fetchCalls.map((c) => c.headers["Idempotency-Key"])).size === 1 && fetchCalls.length === 3);
const callsBefore = fetchCalls.length;
check("A21 an immediate poll does not retry (backoff)", (await E.retryDelivery(deps, O2)) === "not_claimed" && fetchCalls.length === callsBefore);
afterFail.next_attempt_at = new Date(Date.now() - 1000).toISOString();
fetchMode = "ok";
check("A22 after the backoff the next poll delivers", (await E.retryDelivery(deps, O2)) === "sent" && db.music_delivery_emails[0].status === "sent" && db.music_delivery_emails[0].attempts === 2);
check("A23 the retry reused the same idempotency key as the failed attempts", fetchCalls[fetchCalls.length - 1].headers["Idempotency-Key"] === fetchCalls[0].headers["Idempotency-Key"]);

// =====================================================================================================================
// B. The real secure-download route
// =====================================================================================================================
reset();
const O3 = addOrder(), O4 = addOrder({ customer_email: "second@example.com", music_order_items: [{ item_type: "song", track_id: T.B, release_id: null }] });
for (const id of [O3, O4]) { await E.registerDeliveryAtCheckout(deps, id, db.music_orders.find((o) => o.id === id).customer_email, "en"); await E.activateVerifiedDelivery(deps, id); await E.processDelivery(deps, id); }
fetchCalls.length = 0;
const tok3 = tokenFor(O3), tok4 = tokenFor(O4);

let r = await getDl(tok3, T.A);
check("B1 a valid token + a purchased track: 302 redirect", r.status === 302);
check("B2 redirect target is a 10-minute signed URL, nothing else", /^https:\/\/signed\.test\/protected-audio\/u1\/.+\?ttl=600/.test(r.headers.get("location")) && storageCalls.signed.length === 1 && storageCalls.signed[0].ttl === 600 && storageCalls.signed[0].download === "Jay Kay - My Era.mp3", JSON.stringify(storageCalls.signed));
check("B3 the redirect carries no-store and no-referrer", /no-store/.test(r.headers.get("cache-control")) && r.headers.get("referrer-policy") === "no-referrer");
const body302 = await r.text();
check("B4 the response body never shows the private storage path", !body302.includes("u1/"));

const signedBefore = storageCalls.signed.length;
const refuse = async (label, token, trackId) => { const x = await getDl(token, trackId); const j = await x.json().catch(() => null); check(label, x.status === 404 && j?.error === "This download link is not valid or has expired." && x.headers.get("cache-control") === "no-store", `${x.status} ${JSON.stringify(j)}`); };
await refuse("B5 the ORDER id is not a credential", O3, T.A);
await refuse("B6 a made-up token", "x".repeat(43), T.A);
await refuse("B7 a malformed token", "../../etc/passwd", T.A);
await refuse("B8 a malformed track id", tok3, "not-a-uuid");
await refuse("B9 customer 1's token cannot fetch customer 2's track", tok3, T.B);
await refuse("B10 customer 2's token cannot fetch customer 1's track", tok4, T.A);
await refuse("B11 a track the order never bought", tok3, uuid());
await refuse("B12 a different artist's track slipped into a purchased release", tok3, T.FOREIGN);
await refuse("B13 a track with no full file (preview only)", tok3, T.NOFILE);
await refuse("B14 download_enabled=false blocks the download link", tok3, T.NODL);
check("B15 every refusal happened BEFORE any signed URL was created", storageCalls.signed.length === signedBefore);
check("B16 the release tracks that were bought ARE downloadable with the same token", (await getDl(tok3, T.R1)).status === 302 && (await getDl(tok3, T.R2)).status === 302);

const row3 = db.music_delivery_emails.find((x) => x.order_id === O3);
const savedExpiry = row3.token_expires_at; row3.token_expires_at = new Date(Date.now() - 1000).toISOString();
await refuse("B17 an expired token", tok3, T.A);
row3.token_expires_at = savedExpiry;
db.music_orders.find((o) => o.id === O3).payment_status = "refunded";
await refuse("B18 an order that is no longer paid", tok3, T.A);
db.music_orders.find((o) => o.id === O3).payment_status = "paid";
db.tracks.find((t) => t.id === T.A).download_enabled = false;
await refuse("B19 the artist disables downloads AFTER the email went out", tok3, T.A);
db.tracks.find((t) => t.id === T.A).download_enabled = true;
row3.status = "awaiting_payment";
await refuse("B20 a delivery that was never payment-verified", tok3, T.A);
row3.status = "sent";
check("B21 restored: the link works again once the conditions are restored", (await getDl(tok3, T.A)).status === 302);

// =====================================================================================================================
// C. The real customer resend route
// =====================================================================================================================
const link = (cust, order) => db.customer_order_links.push({ id: uuid(), customer_id: cust, order_kind: "music_order", order_id: order });
link("cust-1", O3);
const bodyOf = async (res) => res.json().catch(() => null);

let res = await post({ order_id: O3 });
check("C1 no customer session: 401", res.status === 401);
globalThis.__session = { customer: { id: "cust-1", email: "x@y.com" } };
res = await post({ order_id: O3 }, { origin: "https://evil.test" });
check("C2 cross-site request: 403", res.status === 403);
res = await post({ order_id: "not-a-uuid" });
check("C3 malformed order id: 404", res.status === 404);
const stranger = await post({ order_id: O4 }), missing = await post({ order_id: uuid() });
check("C4 an order owned by someone else is indistinguishable from a missing one (same 404 body)", stranger.status === 404 && missing.status === 404 && JSON.stringify(await bodyOf(stranger)) === JSON.stringify(await bodyOf(missing)));
globalThis.__session = { customer: { id: "cust-2", email: "z@y.com" } };
res = await post({ order_id: O3 });
check("C5 a different signed-in customer cannot resend someone else's order (404)", res.status === 404);
check("C6 none of the refused calls sent anything or changed the delivery", fetchCalls.length === 0 && db.music_delivery_emails.find((x) => x.order_id === O3).resend_count === undefined || db.music_delivery_emails.find((x) => x.order_id === O3).resend_count === 0);

globalThis.__session = { customer: { id: "cust-1", email: "x@y.com" } };
res = await post({ order_id: O3, email: "attacker@evil.test" });
let j = await bodyOf(res);
check("C7 owner resend straight after the original send: cooldown, no email", res.status === 200 && j.result === "cooldown" && fetchCalls.length === 0 && j.ok === false);
check("C8 the response reveals no address of any kind (not even a masked one)", JSON.stringify(j) === JSON.stringify({ ok: false, result: "cooldown" }), JSON.stringify(j));

const oldTok = tokenFor(O3);
Object.assign(db.music_delivery_emails.find((x) => x.order_id === O3), { sent_at: new Date(Date.now() - 10 * 60000).toISOString() });
res = await post({ order_id: O3, email: "attacker@evil.test", to: "attacker@evil.test" });
j = await bodyOf(res);
check("C9 owner resend after the cooldown: sent", res.status === 200 && j.result === "sent" && j.ok === true && fetchCalls.length === 1);
check("C10 the email went ONLY to the address stored at checkout, never the one in the request", JSON.stringify(fetchCalls[0].body.to) === JSON.stringify(["fan@example.com"]) && !JSON.stringify(fetchCalls[0]).includes("attacker@evil.test"));
check("C11 the resend used a NEW idempotency key (v2)", /-v2$/.test(fetchCalls[0].headers["Idempotency-Key"]));
check("C12 the previous link is dead and the new one works", (await getDl(oldTok, T.A)).status === 404 && (await getDl(tokenFor(O3), T.A)).status === 302);
res = await post({ order_id: O3 });
check("C13 an immediate second resend is rate limited", (await bodyOf(res)).result === "cooldown" && fetchCalls.length === 1);
check("C14 resend created no order, no earnings, no new delivery row", db.music_orders.length === 2 && db.music_delivery_emails.length === 2);

// =====================================================================================================================
// D. Public API exposure (what a bare order id returns today) — recorded as findings, not as passes
// =====================================================================================================================
const publicRoute = fs.readFileSync(path.join(SRC, "app/api/music/orders/[id]/route.ts"), "utf8");
const exposesTransId = /pending_fapshi_trans_id:\s*order\.pending_fapshi_trans_id/.test(publicRoute);
check("D1 the public order route no longer returns the Fapshi transaction id (replaced by a boolean payment_pending)", !/pending_fapshi_trans_id:\s*order\.pending_fapshi_trans_id/.test(publicRoute) && /payment_pending:\s*paymentPending/.test(publicRoute));
check("D2 the new delivery routes return no order, customer or payment data", !/pending_fapshi|customer_name|customer_phone|total/.test(fs.readFileSync(path.join(SRC, "app/api/music/delivery/[token]/[trackId]/route.ts"), "utf8")) && !/pending_fapshi|customer_name|customer_phone/.test(fs.readFileSync(path.join(SRC, "app/api/customer/music/resend/route.ts"), "utf8")));

for (const f of [serverStub, sessionStub]) try { fs.unlinkSync(f); } catch { /* ignore */ }
const failed = results.filter((x) => !x.pass);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
