// Artist Appreciation Certificate: after the existing, server-verified music payment, the delivery email also carries a personalised PNG certificate per purchased song.
// This suite proves (1) the ranking and name rules, (2) the certificate content and PNG (really rendered here), (3) that it can only ever be ADDED to the existing delivery email:
// paid orders only, MP3s / secure links / subject untouched, any certificate failure leaves the email byte-identical to what it was, retries are deterministic, (4) the name endpoint,
// (5) the optional checkout field, and (6) that none of the protected Music payment / delivery files changed.
//   Run:  node scripts/tests/musicCertificate.test.mjs
import fs from "fs";
import path from "path";
import assert from "assert";
import { createHash } from "crypto";
import { execSync } from "child_process";
import { createRequire } from "module";
import { makeLoader, makeDb, ttfCodePoints, REPO, SRC } from "./certificateHarness.mjs";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8").replace(/\r\n/g, "\n");
const git = (args) => execSync(`git ${args}`, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const BASE = (() => { try { git("cat-file -e 3594cd7"); return "3594cd7"; } catch { return "HEAD"; } })(); // the revision this feature started from

let passed = 0;
const failures = [];
const test = async (name, fn) => { try { await fn(); passed++; } catch (e) { failures.push(`${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 6).join("\n    ")}`); } };

const L = makeLoader();
const RANK = L.load("lib/music/certificate/ranking.ts");
const NAME = L.load("lib/music/certificate/name.ts");
const FACTS = L.load("lib/music/certificate/facts.ts");
const ART = L.load("lib/music/certificate/artwork.ts");
const RENDER = L.load("lib/music/certificate/render.tsx");
const ATTACH = L.load("lib/music/certificate/attach.ts");
const T = L.load("lib/i18n/translations.ts").translations;

const ORDER = "11111111-1111-4111-8111-111111111111";
const png = (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const md5 = (b) => createHash("md5").update(b).digest("hex");

// ------------------------------------------------------------------ 1. supporter ranking (exclusive ranges, from the verified copies of one song)
await test("ranking: 1,2 Supporter | 3,4 VIP | 5..9 Premium | 10..49 Platinum | 50+ Diamond (every boundary)", () => {
  const expect = { 1: "supporter", 2: "supporter", 3: "vip", 4: "vip", 5: "premium", 9: "premium", 10: "platinum", 49: "platinum", 50: "diamond", 51: "diamond", 500: "diamond" };
  for (const [copies, tier] of Object.entries(expect)) assert.equal(RANK.supporterTier(Number(copies)), tier, `${copies} copies`);
  for (const bad of [0, -1, NaN, Infinity, "5", null, undefined, {}]) assert.equal(RANK.supporterTier(bad), null, `not a verified count: ${String(bad)}`);
  assert.equal(RANK.tierLevel("supporter"), 1); assert.equal(RANK.tierLevel("diamond"), 5);
  assert.deepEqual([...RANK.SUPPORTER_TIERS], ["supporter", "vip", "premium", "platinum", "diamond"]);
});
await test("ranking: the English names are exactly Supporter / VIP Supporter / Premium Supporter / Platinum Supporter / Diamond Supporter (French provided too)", () => {
  assert.deepEqual(T.en.music.certificate.tiers, { supporter: "Supporter", vip: "VIP Supporter", premium: "Premium Supporter", platinum: "Platinum Supporter", diamond: "Diamond Supporter" });
  assert.deepEqual(Object.keys(T.fr.music.certificate.tiers), Object.keys(T.en.music.certificate.tiers));
  assert.deepEqual(Object.keys(T.fr.music.certificate).sort(), Object.keys(T.en.music.certificate).sort(), "EN and FR have the same keys");
});

// ------------------------------------------------------------------ 2. the supporter's name
await test("name: optional, cleaned, 40 characters max (rejected, never cut), anonymous when blank, only drawable characters", () => {
  const c = NAME.cleanSupporterName;
  assert.deepEqual(c(undefined), { ok: true, value: null }); assert.deepEqual(c(null), { ok: true, value: null }); assert.deepEqual(c("   "), { ok: true, value: null });
  assert.deepEqual(c("  Marie   Claire "), { ok: true, value: "Marie Claire" });
  assert.deepEqual(c("Ngozi \u{1F600}"), { ok: true, value: "Ngozi" }, "emoji dropped");
  assert.deepEqual(c("​‮"), { ok: true, value: null }, "invisible / bidi characters only = anonymous");
  assert.deepEqual(c("<b>Ann</b>"), { ok: true, value: "bAnn/b" }, "angle brackets never survive");
  assert.deepEqual(c("x".repeat(40)), { ok: true, value: "x".repeat(40) });
  assert.deepEqual(c("x".repeat(41)), { ok: false, error: "too_long" });
  assert.deepEqual(c(42), { ok: false, error: "invalid" });
  assert.equal(c("ɓɛɓɛ ŋgɔ").value, "ɓɛɓɛ ŋgɔ", "African orthography letters are kept");
  assert.equal(NAME.displaySupporterName("x".repeat(60)), null, "an over-long stored value is not drawn");
  assert.equal(NAME.drawableText("Love \u{1F496} Song"), "Love Song");
});

// ------------------------------------------------------------------ 3. fonts
await test("fonts: embedded base64 == the TTF files, README lists their SHA-256, OFL licences are present, and every drawable code point really has a glyph", () => {
  const dir = path.join(REPO, "src/assets/fonts/certificate");
  const { CERTIFICATE_FONT_BASE64 } = L.load("lib/music/certificate/fontData.ts");
  const map = { cormorantSemiBold: "CormorantGaramond-SemiBold.ttf", interRegular: "Inter-Regular.ttf", interSemiBold: "Inter-SemiBold.ttf" };
  const readme = fs.readFileSync(path.join(dir, "README.md"), "utf8");
  for (const [key, file] of Object.entries(map)) {
    const bytes = fs.readFileSync(path.join(dir, file));
    assert.ok(Buffer.from(CERTIFICATE_FONT_BASE64[key], "base64").equals(bytes), `${file} embedded == file`);
    assert.ok(readme.includes(createHash("sha256").update(bytes).digest("hex")), `${file} hash in README`);
    assert.equal(ttfCodePoints(bytes).has(0x41), true);
  }
  for (const lic of ["OFL-CormorantGaramond.txt", "OFL-Inter.txt"]) assert.match(fs.readFileSync(path.join(dir, lic), "utf8"), /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(readme, /Cormorant Project Authors/); assert.match(readme, /Reserved Font Name/);
  const have = new Set([...ttfCodePoints(fs.readFileSync(path.join(dir, map.cormorantSemiBold)))]);
  const inter = new Set([...ttfCodePoints(fs.readFileSync(path.join(dir, map.interRegular)))].filter((c) => ttfCodePoints(fs.readFileSync(path.join(dir, map.interSemiBold))).has(c)));
  for (const c of inter) have.add(c);
  for (const [a, b] of NAME.CERTIFICATE_GLYPH_RANGES) for (let cp = a; cp <= b; cp++) assert.ok(have.has(cp), `U+${cp.toString(16)} is in a drawable range but no font has it`);
});

// ------------------------------------------------------------------ 4. the facts: only from a PAID order, verified quantities per song
const seed = (over = {}) => ({
  music_orders: [{ id: ORDER, profile_id: "p1", payment_status: "paid", status: "completed", customer_email: "Buyer@Example.com", supporter_name: "Ngozi Adebayo", profiles: { name: "Aya Nova", username: "aya" }, ...over.order }],
  music_order_items: over.items ?? [
    ...[1, 2, 3].map((n) => ({ id: `a${n}`, order_id: ORDER, item_type: "song", track_id: "t1", quantity: 1, created_at: "2027-01-20T10:00:00Z" })),
    { id: "b1", order_id: ORDER, item_type: "song", track_id: "t2", quantity: 1, created_at: "2027-01-20T10:00:00Z" },
    { id: "c1", order_id: ORDER, item_type: "release", track_id: null, quantity: 1, created_at: "2027-01-20T10:00:00Z" },
    { id: "d1", order_id: ORDER, item_type: "merch", track_id: null, quantity: 4, created_at: "2027-01-20T10:00:00Z" },
    { id: "e1", order_id: "22222222-2222-4222-8222-222222222222", item_type: "song", track_id: "t1", quantity: 9, created_at: "2027-01-20T10:00:00Z" },
  ],
  tracks: over.tracks ?? [
    { id: "t1", title: "Midnight Drive", cover_image_url: "https://proj.supabase.co/storage/v1/object/public/uploads/c1.jpg", profile_id: "p1" },
    { id: "t2", title: "Sunrise", cover_image_url: null, profile_id: "p1" },
    { id: "t9", title: "Someone Else's", cover_image_url: null, profile_id: "other" },
  ],
});
await test("facts: a paid order gives one entry per DISTINCT song with that song's own verified copies and tier (songs are never added together)", async () => {
  const db = makeDb(seed());
  const f = await FACTS.loadCertificateFacts(db.client, ORDER);
  assert.deepEqual(f.map((x) => [x.songTitle, x.copies, x.tier]), [["Midnight Drive", 3, "vip"], ["Sunrise", 1, "supporter"]], "3 + 1 copies are NOT combined into 4");
  assert.ok(f.every((x) => x.artistName === "Aya Nova" && x.supporterName === "Ngozi Adebayo" && x.orderId === ORDER));
  assert.equal(f[0].coverUrl.startsWith("https://proj.supabase.co/"), true);
  assert.ok(db.calls.every((c) => c.mode === "select"), "read-only");
});
await test("facts: pending / unpaid / failed / unverified / unknown payment status -> NO certificate", async () => {
  for (const status of ["unpaid", "pending", "failed", "refunded", "FAILED", "", null, undefined]) {
    const db = makeDb(seed({ order: { payment_status: status } }));
    assert.deepEqual(await FACTS.loadCertificateFacts(db.client, ORDER), [], `payment_status=${String(status)}`);
  }
  assert.deepEqual(await FACTS.loadCertificateFacts(makeDb(seed()).client, "33333333-3333-4333-8333-333333333333"), [], "unknown order");
});
await test("facts: copies come from verified song rows only (a row in an order that does not exist, other artists' songs and non-song lines add nothing); 50 copies = Diamond", async () => {
  const items = Array.from({ length: 50 }, (_, i) => ({ id: `x${i}`, order_id: ORDER, item_type: "song", track_id: "t1", quantity: 1, created_at: "2027-01-20T10:00:00Z" }));
  items.push({ id: "y", order_id: ORDER, item_type: "song", track_id: "t9", quantity: 7, created_at: "2027-01-20T10:00:00Z" }); // another artist's track
  const f = await FACTS.loadCertificateFacts(makeDb(seed({ items })).client, ORDER);
  assert.deepEqual(f.map((x) => [x.songId, x.copies, x.tier]), [["t1", 50, "diamond"]]);
  const none = await FACTS.loadCertificateFacts(makeDb(seed({ items: [{ id: "r", order_id: ORDER, item_type: "release", track_id: null, quantity: 1, created_at: "x" }] })).client, ORDER);
  assert.deepEqual(none, [], "an order with no song gets no certificate");
});
await test("facts: before the supporter_name migration is applied the certificate is still made, anonymously; the cap and the order are stable", async () => {
  const db = makeDb(seed(), { fail: ({ table, columns }) => (table === "music_orders" && columns.includes("supporter_name") ? { code: "42703", message: "column music_orders.supporter_name does not exist" } : null) });
  const f = await FACTS.loadCertificateFacts(db.client, ORDER);
  assert.equal(f.length, 2); assert.ok(f.every((x) => x.supporterName === null));
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, order_id: ORDER, item_type: "song", track_id: `m${i}`, quantity: 1, created_at: `2027-01-20T10:00:0${i}Z` }));
  const tracks = many.map((m, i) => ({ id: m.track_id, title: `Song ${i}`, cover_image_url: null, profile_id: "p1" }));
  const capped = await FACTS.loadCertificateFacts(makeDb(seed({ items: many, tracks })).client, ORDER);
  assert.equal(capped.length, FACTS.MAX_CERTIFICATES_PER_ORDER);
  assert.deepEqual(capped.map((x) => x.songTitle), ["Song 0", "Song 1", "Song 2", "Song 3", "Song 4", "Song 5"]);
  assert.deepEqual((await FACTS.loadCertificateFacts(makeDb(seed({ tracks: [...tracks.slice().reverse()], items: many })).client, ORDER)).map((x) => x.songId), capped.map((x) => x.songId), "stable regardless of row order");
});
// ---- CUMULATIVE ranking: per song, per buyer (the order's delivery email, within the artist), across all paid orders
const BUYER = "buyer@example.com";
const orderRow = (id, over = {}) => ({ id, profile_id: "p1", payment_status: "paid", status: "completed", customer_email: BUYER, supporter_name: null, profiles: { name: "Aya Nova", username: "aya" }, ...over });
const songRows = (orderId, track, n) => Array.from({ length: n }, (_, i) => ({ id: `${orderId}-${track}-${i}`, order_id: orderId, item_type: "song", track_id: track, quantity: 1, created_at: "2027-01-20T10:00:00Z" }));
const TRACKS = [
  { id: "t1", title: "Midnight Drive", cover_image_url: null, profile_id: "p1" },
  { id: "t2", title: "Sunrise", cover_image_url: null, profile_id: "p1" },
  { id: "tx", title: "Other Artist Song", cover_image_url: null, profile_id: "p2" },
];
const O = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const cumDb = (orders, items, hooks) => makeDb({ music_orders: orders, music_order_items: items, tracks: TRACKS }, hooks);
const byTitle = (facts) => Object.fromEntries(facts.map((f) => [f.songTitle, [f.copies, f.tier]]));

await test("ranking is CUMULATIVE per song: the buyer's paid copies of that song across ALL their paid orders count (this order + earlier ones), matched on the delivery email regardless of letter case (the order route stores it trimmed)", async () => {
  const db = cumDb(
    [orderRow(O(1), { supporter_name: "Ngozi" }), orderRow(O(2), { customer_email: "BUYER@Example.com", supporter_name: "Someone Else" }), orderRow(O(3), { customer_email: "Buyer@example.COM" })],
    [...songRows(O(1), "t1", 1), ...songRows(O(2), "t1", 2), ...songRows(O(3), "t1", 1)]
  );
  const f = await FACTS.loadCertificateFacts(db.client, O(1));
  assert.equal(f.length, 1);
  assert.deepEqual([f[0].copies, f[0].copiesThisOrder, f[0].tier], [4, 1, "vip"], "1 now + 2 + 1 earlier = 4 -> VIP Supporter (not Supporter)");
  assert.equal(f[0].supporterName, "Ngozi", "the name printed is this order's own, never another order's");
  const later = await FACTS.loadCertificateFacts(db.client, O(3));
  assert.deepEqual([later[0].copies, later[0].tier], [4, "vip"], "every paid order of the buyer sees the same running total");
  assert.ok(db.calls.every((c) => c.mode === "select"), "read-only");
});
await test("ranking: unpaid, pending, failed, cancelled and refunded orders add NOTHING; other buyers' orders and other artists' orders add nothing", async () => {
  const noise = [
    orderRow(O(2), { payment_status: "unpaid" }), orderRow(O(3), { payment_status: "pending" }), orderRow(O(4), { payment_status: "failed" }),
    orderRow(O(5), { status: "cancelled" }), orderRow(O(6), { status: "refunded" }),
    orderRow(O(7), { customer_email: "someone.else@example.com" }), orderRow("00000000-0000-4000-8000-000000000008", { profile_id: "p2" }),
  ];
  const items = [...songRows(O(1), "t1", 1), ...[2, 3, 4, 5, 6, 7].flatMap((n) => songRows(O(n), "t1", 5)), ...songRows("00000000-0000-4000-8000-000000000008", "t1", 5)];
  const f = await FACTS.loadCertificateFacts(cumDb([orderRow(O(1)), ...noise], items).client, O(1));
  assert.deepEqual([f[0].copies, f[0].tier], [1, "supporter"], "only the one verified copy counts");
  const withPaid = await FACTS.loadCertificateFacts(cumDb([orderRow(O(1)), orderRow(O(2)), ...noise.slice(1)], [...items.filter((i) => i.order_id !== O(2)), ...songRows(O(2), "t1", 2)]).client, O(1));
  assert.deepEqual([withPaid[0].copies, withPaid[0].tier], [3, "vip"], "...and one more PAID order does count: 1 + 2 = 3");
});
await test("ranking: each song is ranked on its own; buying another song never raises or changes a song's level", async () => {
  const orders = [orderRow(O(1)), orderRow(O(2))];
  const base = [...songRows(O(1), "t1", 3), ...songRows(O(1), "t2", 1), ...songRows(O(2), "t1", 2)];
  assert.deepEqual(byTitle(await FACTS.loadCertificateFacts(cumDb(orders, base).client, O(1))), { "Midnight Drive": [5, "premium"], Sunrise: [1, "supporter"] });
  const moreOfB = await FACTS.loadCertificateFacts(cumDb([...orders, orderRow(O(3))], [...base, ...songRows(O(3), "t2", 10)]).client, O(1));
  assert.deepEqual(byTitle(moreOfB), { "Midnight Drive": [5, "premium"], Sunrise: [11, "platinum"] }, "song B jumped to Platinum; song A stayed Premium (not 16 = Platinum)");
  const total = moreOfB.reduce((n, x) => n + x.copies, 0);
  assert.ok(total === 16 && moreOfB.every((x) => x.copies < 16), "copies of different songs are never added together");
});
await test("ranking: the exact tier boundaries hold on the cumulative total (2 earlier + 1 now = VIP, 49 total = Platinum, 50 total = Diamond ...)", async () => {
  const want = { 1: "supporter", 2: "supporter", 3: "vip", 4: "vip", 5: "premium", 9: "premium", 10: "platinum", 49: "platinum", 50: "diamond" };
  for (const [total, tier] of Object.entries(want)) {
    const prior = Number(total) - 1;
    const orders = [orderRow(O(1)), ...(prior ? [orderRow(O(2))] : [])];
    const items = [...songRows(O(1), "t1", 1), ...(prior ? songRows(O(2), "t1", prior) : [])];
    const f = await FACTS.loadCertificateFacts(cumDb(orders, items).client, O(1));
    assert.deepEqual([f[0].copies, f[0].tier], [Number(total), tier], `${total} copies in total`);
  }
});
await test("buyer matching is exact and private: '_' and '%' in an address are not wildcards, nothing but song/copies/level leaves the module, and no phone or name is ever read", async () => {
  const items = [...songRows(O(1), "t1", 1), ...songRows(O(2), "t1", 7), ...songRows(O(3), "t1", 7)];
  const f = await FACTS.loadCertificateFacts(cumDb([orderRow(O(1), { customer_email: "a_b@example.com" }), orderRow(O(2), { customer_email: "axb@example.com" }), orderRow(O(3), { customer_email: "a%b@example.com" })], items).client, O(1));
  assert.deepEqual([f[0].copies, f[0].tier], [1, "supporter"], "a_b@ is not matched by axb@ or a%b@");
  assert.equal(FACTS.escapeLike("a_b%c\\d@x.com"), "a\\_b\\%c\\\\d@x.com");
  const db = cumDb([orderRow(O(1)), orderRow(O(2))], [...songRows(O(1), "t1", 1), ...songRows(O(2), "t1", 1)]);
  const out = await FACTS.loadCertificateFacts(db.client, O(1));
  assert.ok(!JSON.stringify(out).includes("example.com") && !/phone|email|customer/i.test(Object.keys(out[0]).join()), "the facts carry no contact detail");
  for (const c of db.calls) assert.ok(!/customer_phone|customer_name|phone/.test(c.columns), `${c.table}: no phone / legal-name column is ever selected (${c.columns})`);
});
await test("ranking: if the earlier-orders lookup cannot be made the certificate is still produced from this order alone (it can only under-state, never block the email)", async () => {
  const items = [...songRows(O(1), "t1", 1), ...songRows(O(2), "t1", 4)];
  const failing = cumDb([orderRow(O(1)), orderRow(O(2))], items, { fail: ({ table, columns }) => (table === "music_order_items" && columns.startsWith("order_id") ? { code: "XX000", message: "db error" } : null) });
  const f = await FACTS.loadCertificateFacts(failing.client, O(1));
  assert.deepEqual([f[0].copies, f[0].tier], [1, "supporter"]);
  const ordersFail = await FACTS.loadCertificateFacts(cumDb([orderRow(O(1)), orderRow(O(2))], items, { fail: ({ table, columns }) => (table === "music_orders" && columns.startsWith("id, status, payment_status") ? { code: "XX000", message: "db error" } : null) }).client, O(1));
  assert.deepEqual([ordersFail[0].copies, ordersFail[0].tier], [1, "supporter"]);
  const noEmail = await FACTS.loadCertificateFacts(cumDb([orderRow(O(1), { customer_email: null }), orderRow(O(2), { customer_email: null })], items).client, O(1));
  assert.deepEqual([noEmail[0].copies, noEmail[0].tier], [1, "supporter"], "no usable address = no cross-order matching");
});
await test("ranking: a certificate is never made for the order being delivered if that order is cancelled or refunded; the certificate shows the cumulative total it is ranked on", async () => {
  for (const status of ["cancelled", "refunded"]) assert.deepEqual(await FACTS.loadCertificateFacts(cumDb([orderRow(O(1), { status })], songRows(O(1), "t1", 3)).client, O(1)), [], status);
  const f = await FACTS.loadCertificateFacts(cumDb([orderRow(O(1)), orderRow(O(2))], [...songRows(O(1), "t1", 1), ...songRows(O(2), "t1", 9)]).client, O(1));
  const m = RENDER.certificateModel({ locale: "en", artistName: f[0].artistName, songTitle: f[0].songTitle, copies: f[0].copies, tier: f[0].tier, supporterName: null, artworkDataUrl: null });
  assert.deepEqual([m.copies, m.status], ["10", "PLATINUM SUPPORTER"], "10 copies shown, Platinum: the number and the level always agree");
});
await test("facts: a supporter name that is unusable or over-long is not drawn (anonymous)", async () => {
  for (const stored of ["", "   ", "x".repeat(60), "​"]) assert.equal((await FACTS.loadCertificateFacts(makeDb(seed({ order: { supporter_name: stored } })).client, ORDER))[0].supporterName, null);
});

// ------------------------------------------------------------------ 5. artwork: only this project's own storage, https, bounded, re-encoded
await test("artwork: only https cover URLs on this project's storage host are fetched; everything else is refused before any request", async () => {
  const hosts = ART.allowedArtworkHosts({ NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co" });
  assert.deepEqual(hosts, ["proj.supabase.co"]);
  for (const ok of ["https://proj.supabase.co/storage/v1/object/public/uploads/a.jpg"]) assert.equal(ART.isFetchableArtworkUrl(ok, hosts), true);
  for (const bad of ["http://proj.supabase.co/a.jpg", "https://evil.example/a.jpg", "https://169.254.169.254/latest/meta-data", "https://proj.supabase.co.evil.example/a.jpg", "https://user:pw@proj.supabase.co/a.jpg", "https://proj.supabase.co:8443/a.jpg", "file:///etc/passwd", "javascript:alert(1)", "", null, undefined, "not a url"]) assert.equal(ART.isFetchableArtworkUrl(bad, hosts), false, String(bad));
  let called = 0;
  assert.equal(await ART.fetchArtworkDataUrl("https://evil.example/a.jpg", { hosts, fetchImpl: async () => { called++; throw new Error("must not be called"); } }), null);
  assert.equal(called, 0);
  assert.deepEqual(ART.allowedArtworkHosts({}), [], "no configured host = no artwork (safe default)");
});
await test("artwork: a real image is decoded and re-encoded to a 720px JPEG data URL; non-images, oversize, errors and redirects give null", async () => {
  const hosts = ["proj.supabase.co"], url = "https://proj.supabase.co/a.png";
  const src = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#3344aa" } }).png().toBuffer();
  const mk = (over = {}) => async (u, init) => ({ ok: true, headers: { get: (n) => ({ "content-type": "image/png", ...over.headers }[n.toLowerCase()] ?? null) }, arrayBuffer: async () => over.body ?? src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength), __init: init });
  let seen; const spy = async (u, init) => { seen = init; return mk()(u, init); };
  const out = await ART.fetchArtworkDataUrl(url, { hosts, fetchImpl: spy });
  assert.match(out, /^data:image\/jpeg;base64,/); assert.equal(seen.redirect, "error", "redirects are refused");
  const meta = await sharp(Buffer.from(out.split(",")[1], "base64")).metadata();
  assert.deepEqual([meta.width, meta.height, meta.format], [ART.ARTWORK_SIZE, ART.ARTWORK_SIZE, "jpeg"]);
  assert.equal(await ART.fetchArtworkDataUrl(url, { hosts, fetchImpl: mk({ headers: { "content-type": "text/html" } }) }), null);
  assert.equal(await ART.fetchArtworkDataUrl(url, { hosts, fetchImpl: mk({ body: Buffer.from("<html>not an image</html>").buffer }) }), null);
  assert.equal(await ART.fetchArtworkDataUrl(url, { hosts, fetchImpl: mk({ headers: { "content-length": String(ART.ARTWORK_MAX_BYTES + 1) } }) }), null);
  assert.equal(await ART.fetchArtworkDataUrl(url, { hosts, fetchImpl: async () => { throw new Error("network"); } }), null);
  assert.equal(await ART.fetchArtworkDataUrl(url, { hosts, fetchImpl: async () => ({ ok: false, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) }) }), null);
  assert.equal(await ART.fetchArtworkDataUrl(url, { hosts, timeoutMs: 20, fetchImpl: (u, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted")))) }), null, "a slow server is abandoned");
});

// ------------------------------------------------------------------ 6. the certificate itself
const base = { locale: "en", artistName: "Aya Nova", songTitle: "Midnight Drive", copies: 3, tier: "vip", supporterName: "Ngozi Adebayo", artworkDataUrl: null };
const jpeg = "data:image/jpeg;base64," + (await sharp({ create: { width: 720, height: 720, channels: 3, background: "#a33" } }).jpeg().toBuffer()).toString("base64");
await test("content: artist, song, verified copies, category and supporter name are exactly what is drawn (EN and FR); nothing private is an input", () => {
  const m = RENDER.certificateModel(base);
  assert.deepEqual([m.artist, m.song, m.copies, m.status, m.supporterName, m.level], ["Aya Nova", "Midnight Drive", "3", "VIP SUPPORTER", "Ngozi Adebayo", 2]);
  assert.equal(m.brand, "RINGO CONNECT"); assert.equal(m.thankYou, "THANK YOU!"); assert.equal(m.thanksFor, "Thank you for purchasing a song from Aya Nova.");
  assert.equal(m.supportLine, "Your support helps keep music alive."); assert.equal(m.details, "PURCHASE DETAILS"); assert.equal(m.songLabel, "Song"); assert.equal(m.copiesLabel, "Copies Purchased");
  const fr = RENDER.certificateModel({ ...base, locale: "fr", tier: "diamond", copies: 50 });
  assert.deepEqual([fr.thankYou, fr.supportLine, fr.status, fr.copiesLabel], ["MERCI !", "Votre soutien aide à faire vivre la musique.", "SUPPORTER DIAMANT", "Exemplaires achetés"]);
  assert.ok(!/Fan Name/i.test(JSON.stringify(m)), 'never "Fan Name"');
  assert.ok(!/means the world|African music/i.test(JSON.stringify(T.en.music.certificate)), "the superseded sentence is gone");
  for (const k of Object.keys(RENDER.certificateModel(base))) assert.ok(!/phone|email|payment|reference|customer/i.test(k), `model has no private field: ${k}`);
  assert.deepEqual(Object.keys(base).sort(), ["artistName", "artworkDataUrl", "copies", "locale", "songTitle", "supporterName", "tier"], "the renderer's whole input: no contact, payment or customer data");
});
await test("content: anonymous supporter shows no name, only the category; an undrawable artist or song makes no certificate", () => {
  const m = RENDER.certificateModel({ ...base, supporterName: null });
  assert.equal(m.supporterName, null); assert.equal(m.status, "VIP SUPPORTER");
  assert.throws(() => RENDER.certificateModel({ ...base, artistName: "\u{1F3B5}" }), /certificate_text_not_drawable/);
  assert.throws(() => RENDER.certificateModel({ ...base, songTitle: "العربية" }), /certificate_text_not_drawable/);
  assert.equal(RENDER.certificateModel({ ...base, songTitle: "Love \u{1F496} Song" }).song, "Love Song");
  assert.equal(RENDER.certificateModel({ ...base, songTitle: "A ".repeat(80) }).song.endsWith("…"), true, "very long titles are shortened with an ellipsis");
});
let rendered;
await test("render: a valid portrait PNG (1080 x 1920), a few hundred KB at most, drawn with the song artwork when there is one", async () => {
  rendered = {};
  for (const [name, input] of [["plain", base], ["art", { ...base, artworkDataUrl: jpeg }]]) {
    const b = await RENDER.renderCertificatePng(input);
    rendered[name] = b;
    assert.ok(png(b), "PNG signature");
    const meta = await sharp(b).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ["png", RENDER.CERTIFICATE_WIDTH, RENDER.CERTIFICATE_HEIGHT]);
    assert.ok(b.length > 20_000 && b.length < 900_000, `size ${b.length}`);
  }
  assert.notEqual(md5(rendered.plain), md5(rendered.art), "the artwork changes the picture");
  // the artwork really is in the picture: the artwork's red shows up in the matted square, absent in the plain version
  const centre = async (b) => {
    const { data, info } = await sharp(b).extract({ left: 540 - 20, top: 760, width: 40, height: 40 }).raw().toBuffer({ resolveWithObject: true });
    const mean = [0, 0, 0];
    for (let i = 0; i < data.length; i += info.channels) for (let c = 0; c < 3; c++) mean[c] += data[i + c];
    return mean.map((v) => Math.round(v / (data.length / info.channels)));
  };
  const [r, g, bl] = await centre(rendered.art);
  assert.ok(r > 140 && g < 90 && bl < 90, `artwork colour present (${r},${g},${bl})`);
  const [pr, , pb] = await centre(rendered.plain);
  assert.ok(!(pr > 140 && pb < 90), "no artwork colour without artwork");
});
await test("render: deterministic (same input = byte-identical PNG), and every supporter level and the anonymous version look different but share one layout", async () => {
  const again = await RENDER.renderCertificatePng(base);
  assert.equal(md5(again), md5(rendered.plain), "identical bytes on a second render");
  const seen = new Set();
  for (const [tier, copies] of [["supporter", 1], ["vip", 3], ["premium", 5], ["platinum", 10], ["diamond", 50]]) {
    const b = await RENDER.renderCertificatePng({ ...base, tier, copies });
    const meta = await sharp(b).metadata();
    assert.deepEqual([meta.width, meta.height], [1080, 1920]);
    seen.add(md5(b));
  }
  assert.equal(seen.size, 5, "five distinct certificates");
  assert.notEqual(md5(await RENDER.renderCertificatePng({ ...base, supporterName: null })), md5(rendered.plain));
  assert.notEqual(md5(await RENDER.renderCertificatePng({ ...base, locale: "fr" })), md5(rendered.plain));
});
await test("render: long names, African-orthography letters and emoji render without exploding the layout (and without any network lookup)", async () => {
  const started = Date.now();
  const long = await RENDER.renderCertificatePng({ ...base, artistName: "Les Frères Essomba & The Douala Orchestra of Cameroon", songTitle: "Ma chérie, reviens à la maison avant la fin de la saison des pluies", supporterName: "Jean-Baptiste Kamdem Nzeukou Fotso" });
  const ipa = await RENDER.renderCertificatePng({ ...base, artistName: "Ɓàbá Ɗɛrè \u{1F3B5}", songTitle: "ŋgɔ ɓɛɓɛ \u{1F496}", supporterName: "ɓɛɓɛ ŋgɔ ɗɔ \u{1F600}" });
  for (const b of [long, ipa]) { assert.ok(png(b)); const m = await sharp(b).metadata(); assert.deepEqual([m.width, m.height], [1080, 1920]); }
  assert.ok(Date.now() - started < 20_000, "no slow network fallback");
});

// ------------------------------------------------------------------ 7. adding it to the existing delivery email
const BASE_HTML = '<!doctype html><html lang="en"><body><table><tr><td>Your music purchase is ready!</td></tr><tr><td><a href="https://ringoconnectltd.com/api/music/delivery/TOKEN/t1">Download</a></td></tr><tr><td style="border-top:1px solid #E5E7EB;"></td></tr><tr><td style="padding:16px 28px 22px;">Thank you for supporting independent artists through Ringo Connect.</td></tr></table></body></html>';
const mp3 = Buffer.from("ID3-MP3-BYTES");
const sendInput = (over = {}) => ({ to: "buyer@example.com", subject: "Your music purchase is ready — Midnight Drive", html: BASE_HTML, replyTo: "artist@example.com", attachments: [{ filename: "Aya Nova - Midnight Drive.mp3", content: mp3 }], idempotencyKey: "music-delivery-row1-v1", orderId: ORDER, ...over });
const facts = (over = {}) => ({ orderId: ORDER, songId: "t1", songTitle: "Midnight Drive", artistName: "Aya Nova", coverUrl: null, copies: 3, tier: "vip", supporterName: "Ngozi", ...over });
const fakeDeps = (list, over = {}) => {
  const rendered = [];
  return {
    rendered,
    loadFacts: async () => list,
    artwork: async () => null,
    render: async (i) => { rendered.push(i); return Buffer.from(`PNG:${i.songTitle}:${i.copies}:${i.tier}:${i.supporterName}`); },
    ...over,
  };
};
await test("email: the certificate is ADDED: MP3 first and untouched, the PNG after it, subject / recipient / reply-to unchanged, the approved wording in the body, the secure link untouched", async () => {
  const input = sendInput();
  const out = await ATTACH.withCertificates(input, fakeDeps([facts()]));
  assert.equal(out.subject, input.subject); assert.equal(out.to, input.to); assert.equal(out.replyTo, input.replyTo); assert.equal(out.orderId, input.orderId);
  assert.equal(out.attachments.length, 2); assert.deepEqual(out.attachments[0], input.attachments[0], "the MP3 attachment is the same object content, first");
  assert.match(out.attachments[1].filename, /^Appreciation Certificate - Aya Nova - Midnight Drive\.png$/);
  assert.ok(out.html.includes('href="https://ringoconnectltd.com/api/music/delivery/TOKEN/t1"'), "the secure link is still there");
  assert.ok(out.html.includes("Thank you for purchasing Midnight Drive from Aya Nova."));
  assert.ok(out.html.includes("Your support helps keep music alive."));
  assert.ok(out.html.includes("We appreciate you being part of this journey."));
  assert.ok(out.html.indexOf("Midnight Drive from Aya Nova") < out.html.indexOf("Thank you for supporting independent artists"), "the message sits above the existing sign-off");
  assert.ok(out.html.startsWith(BASE_HTML.slice(0, BASE_HTML.indexOf('<tr><td style="border-top'))), "everything before the insertion point is byte-identical");
  assert.ok(out.html.endsWith(BASE_HTML.slice(BASE_HTML.lastIndexOf('<tr><td style="border-top'))), "everything after it is byte-identical");
  assert.equal(input.attachments.length, 1, "the caller's input was not mutated");
  const fr = await ATTACH.withCertificates(sendInput({ html: BASE_HTML.replace('lang="en"', 'lang="fr"') }), fakeDeps([facts()]));
  assert.ok(fr.html.includes("Merci d&#39;avoir") || fr.html.includes("Merci d'avoir") || fr.html.includes("Merci d"), "French email gets the French wording");
  assert.match(fr.attachments[1].filename, /^Certificat de remerciement/);
});
await test("email: one certificate per DISTINCT song, each ranked on its own copies, all on the same email", async () => {
  const deps = fakeDeps([facts({ songId: "t1", songTitle: "Midnight Drive", copies: 3, tier: "vip" }), facts({ songId: "t2", songTitle: "Sunrise", copies: 1, tier: "supporter" })]);
  const out = await ATTACH.withCertificates(sendInput(), deps);
  assert.equal(out.attachments.length, 3, "MP3 + 2 certificates");
  assert.deepEqual(deps.rendered.map((r) => [r.songTitle, r.copies, r.tier]), [["Midnight Drive", 3, "vip"], ["Sunrise", 1, "supporter"]]);
  assert.ok(out.html.includes("purchasing Midnight Drive from Aya Nova") && out.html.includes("purchasing Sunrise from Aya Nova"));
  assert.equal(new Set(out.attachments.map((a) => a.filename)).size, 3, "unique file names");
  const dup = await ATTACH.withCertificates(sendInput(), fakeDeps([facts({ songId: "a", songTitle: "Same" }), facts({ songId: "b", songTitle: "Same" })]));
  assert.equal(new Set(dup.attachments.map((a) => a.filename)).size, 3, "two songs with one title still get distinct file names");
});
await test("email: ANY failure leaves the email exactly as the delivery built it (no certificate facts, render error, artwork error, database error, timeout, nothing drawable)", async () => {
  const input = sendInput();
  const scenarios = {
    "no songs / unpaid": fakeDeps([]),
    "facts throw": fakeDeps([], { loadFacts: async () => { throw new Error("db down"); } }),
    "render throws": fakeDeps([facts()], { render: async () => { throw new Error("boom"); } }),
    "render returns nothing": fakeDeps([facts()], { render: async () => Buffer.alloc(0) }),
  };
  for (const [label, deps] of Object.entries(scenarios)) {
    const out = await ATTACH.withCertificates(input, deps);
    assert.deepEqual(out, input, label);
    assert.equal(out.idempotencyKey, "music-delivery-row1-v1", `${label}: key unchanged`);
  }
  assert.deepEqual(await ATTACH.withCertificates(input, fakeDeps([facts()], { artwork: async () => { throw new Error("cover down"); } })).then((o) => o.attachments.length), [2].length ? 2 : 0, "an artwork failure only means a certificate without artwork");
  const slow = await ATTACH.withCertificates(input, fakeDeps([facts()], { render: () => new Promise(() => {}) }), 30);
  assert.deepEqual(slow, input, "a hung renderer is abandoned after the budget");
  const partial = await ATTACH.withCertificates(input, fakeDeps([facts({ songId: "a", songTitle: "One" }), facts({ songId: "b", songTitle: "Two" })], { render: async (i) => { if (i.songTitle === "One") throw new Error("x"); return Buffer.from("PNG"); } }));
  assert.equal(partial.attachments.length, 2, "one failing certificate does not stop the other");
  assert.ok(partial.html.includes("purchasing Two") && !partial.html.includes("purchasing One"));
});
await test("email: a body this code does not recognise still gets the attachment, never an error", async () => {
  const out = await ATTACH.withCertificates(sendInput({ html: "<p>custom</p>" }), fakeDeps([facts()]));
  assert.equal(out.html, "<p>custom</p>"); assert.equal(out.attachments.length, 2);
});
await test("retry safety: the same order gives byte-identical attachments and the same key every time; with no certificate the key is the original", async () => {
  const a = await ATTACH.withCertificates(sendInput(), fakeDeps([facts()])), b = await ATTACH.withCertificates(sendInput(), fakeDeps([facts()]));
  assert.deepEqual(a, b);
  assert.match(a.idempotencyKey, /^music-delivery-row1-v1-c[0-9a-f]{12}$/);
  assert.notEqual((await ATTACH.withCertificates(sendInput(), fakeDeps([facts({ copies: 5, tier: "premium" })]))).idempotencyKey, a.idempotencyKey, "a different certificate is a different send");
  assert.equal(ATTACH.certificateKey("k", []), "k");
  assert.ok(ATTACH.certificateKey("x".repeat(300), [Buffer.from("a")]).length <= 256);
  assert.equal(ATTACH.emailLocale('<html lang="fr">'), "fr"); assert.equal(ATTACH.emailLocale("<p>"), "en");
  assert.ok(!/[\\/:*?"<>|]/.test(ATTACH.certificateFileName("en", 'A/B:C', 'D*E?"F<G>')), "file names are safe");
});

// ------------------------------------------------------------------ 8. wired into the real send(), and the real delivery engine
const DELIVERY_ORDER = (status) => ({ id: ORDER, paymentStatus: status, customerEmail: "buyer@example.com", artistName: "Aya Nova", replyTo: null, hasMusicItems: true, tracks: [{ id: "t1", title: "Midnight Drive", artistName: "Aya Nova", path: "p/t1.mp3", downloadEnabled: true }] });
function deliveryRun({ status = "paid", overrides = {}, dbSeed = seed(), dbHooks } = {}) {
  const sent = [];
  const db = makeDb(dbSeed, dbHooks);
  const ld = makeLoader({
    "@/lib/supabase/server": { createAdminClient: () => db.client },
    "@/lib/email/provider": { sendEmail: async (m) => { sent.push(m); return { ok: true, providerMessageId: "msg1" }; } },
    "@/lib/fapshi": { fapshiGetStatus: async () => ({ status: "SUCCESSFUL" }) },
    ...overrides,
  });
  const depsMod = ld.load("lib/music/delivery/deps.ts"), engine = ld.load("lib/music/delivery/engine.ts");
  const real = depsMod.buildDeliveryDeps(db.client);
  const row = { id: "row1", order_id: ORDER, recipient_email: "buyer@example.com", locale: "en", status: "pending", attempts: 1, attempts_floor: 0, next_attempt_at: "2027-01-20T00:00:00Z", token_version: 1, token_expires_at: null, sent_at: null };
  const log = { completed: [], released: [] };
  const deps = {
    store: { claim: async () => row, setToken: async () => {}, complete: async (r, res) => { log.completed.push(res); return true; }, release: async (r, res) => { log.released.push(res); }, loadOrder: async () => DELIVERY_ORDER(status), getRow: async () => row },
    now: () => new Date("2027-01-20T12:00:00Z"), tokenSecret: () => "test-secret-test-secret", siteUrl: () => "https://ringoconnectltd.com",
    fileSize: async () => 1000, readFile: async () => Buffer.from("REAL-MP3-BYTES"), send: real.send, verifyFapshiPaid: async () => true,
  };
  return { engine, deps, sent, log, db };
}
const certOk = {}; // real attach module
const certBroken = { "@/lib/music/certificate/attach": () => { throw new Error("module failed to load"); } };
const certRenderBroken = { "@/lib/music/certificate/render": { renderCertificatePng: async () => { throw new Error("renderer crashed"); }, CERTIFICATE_WIDTH: 1080, CERTIFICATE_HEIGHT: 1920 } };
await test("engine + real send(): a verified purchase is delivered as before PLUS the certificate (MP3, secure links, subject and recipient identical to the no-certificate email)", async () => {
  const baseline = deliveryRun({ overrides: certBroken });
  assert.equal(await baseline.engine.processDelivery(baseline.deps, ORDER), "sent");
  const withCert = deliveryRun({ overrides: certOk });
  assert.equal(await withCert.engine.processDelivery(withCert.deps, ORDER), "sent");
  assert.equal(baseline.sent.length, 1); assert.equal(withCert.sent.length, 1, "exactly one email");
  const A = baseline.sent[0], B = withCert.sent[0];
  assert.equal(B.subject, A.subject, "the existing subject is unchanged"); assert.equal(B.to, A.to); assert.equal(B.replyTo, A.replyTo);
  assert.deepEqual(B.attachments[0], A.attachments[0], "the MP3 attachment is identical");
  assert.equal(B.attachments[0].content.toString(), "REAL-MP3-BYTES"); assert.match(B.attachments[0].filename, /\.mp3$/);
  assert.equal(B.attachments.length, 3, "MP3 + a certificate for each of the two songs bought");
  assert.ok(B.attachments.slice(1).every((a) => png(a.content) && a.filename.endsWith(".png")));
  const links = (h) => [...h.matchAll(/href="([^"]*\/api\/music\/delivery\/[^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(links(B.html), links(A.html)); assert.ok(links(A.html).length > 0, "the secure download link is present in both");
  assert.ok(B.html.includes("Thank you for purchasing Midnight Drive from Aya Nova.") && B.html.includes("Your support helps keep music alive."));
  assert.ok(B.idempotencyKey.startsWith(A.idempotencyKey), "same send, key only suffixed");
  assert.equal(withCert.log.completed.length, 1); assert.equal(baseline.log.completed.length, 1);
});
await test("production wiring end to end: database facts -> the song's cover is DOWNLOADED from this project's storage -> Next's own renderer -> PNG attached to the existing delivery email (MP3, secure link and subject intact)", async () => {
  const cover = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#2255cc" } }).png().toBuffer();
  const asked = [];
  const realFetch = globalThis.fetch, realEnv = process.env.NEXT_PUBLIC_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://proj.supabase.co";
  globalThis.fetch = async (url, init) => { asked.push([String(url), init?.redirect]); return { ok: true, headers: { get: (n) => ({ "content-type": "image/png" }[n.toLowerCase()] ?? null) }, arrayBuffer: async () => cover.buffer.slice(cover.byteOffset, cover.byteOffset + cover.byteLength) }; };
  try {
    const run = deliveryRun({ overrides: certOk });
    assert.equal(await run.engine.processDelivery(run.deps, ORDER), "sent");
    assert.equal(run.sent.length, 1, "one email");
    const m = run.sent[0];
    assert.deepEqual(asked, [["https://proj.supabase.co/storage/v1/object/public/uploads/c1.jpg", "error"]], "only the artist's own cover, on this project's storage host, redirects refused");
    assert.equal(m.attachments[0].content.toString(), "REAL-MP3-BYTES", "the MP3 attachment is first and untouched");
    const certs = m.attachments.slice(1);
    assert.equal(certs.length, 2);
    for (const c of certs) { const meta = await sharp(c.content).metadata(); assert.deepEqual([meta.format, meta.width, meta.height], ["png", 1080, 1920], c.filename); }
    const px = async (b) => { const { data, info } = await sharp(b).extract({ left: 520, top: 760, width: 40, height: 40 }).raw().toBuffer({ resolveWithObject: true }); let r = 0, g = 0, bl = 0; for (let i = 0; i < data.length; i += info.channels) { r += data[i]; g += data[i + 1]; bl += data[i + 2]; } const n = data.length / info.channels; return [r / n, g / n, bl / n].map(Math.round); };
    const [r, g, b] = await px(certs[0].content);
    assert.ok(b > 150 && r < 90, `the downloaded cover is on the first certificate (rgb ${r},${g},${b})`);
    const [r2, , b2] = await px(certs[1].content);
    assert.ok(!(b2 > 150 && r2 < 90), "the song without a cover gets the typographic placeholder, not someone else's picture");
    assert.ok(m.html.includes("/api/music/delivery/") && m.subject.startsWith("Your music purchase is ready"), "secure link and the existing subject intact");
    assert.equal(run.log.completed.length, 1);
  } finally {
    globalThis.fetch = realFetch;
    if (realEnv === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = realEnv;
  }
});
await test("engine + real send(): if the certificate cannot be made (module fails to load / renderer crashes / database error) the delivery email is BYTE-IDENTICAL to the one without the feature, and the order still completes", async () => {
  const baseline = deliveryRun({ overrides: certBroken });
  await baseline.engine.processDelivery(baseline.deps, ORDER);
  const A = baseline.sent[0];
  for (const [label, run] of [
    ["renderer crashes", deliveryRun({ overrides: certRenderBroken })],
    ["database error while reading the facts", deliveryRun({ overrides: certOk, dbHooks: { fail: ({ table }) => (table === "tracks" ? { code: "XX000", message: "db error" } : null) } })],
  ]) {
    assert.equal(await run.engine.processDelivery(run.deps, ORDER), "sent", label);
    assert.equal(run.sent.length, 1, `${label}: exactly one email`);
    assert.deepEqual(run.sent[0], A, `${label}: identical to the email without the feature`);
    assert.equal(run.log.completed.length, 1, `${label}: delivery recorded as sent`);
    assert.equal(run.log.released.length, 0, `${label}: nothing was released for retry because of the certificate`);
  }
});
await test("engine + real send(): pending, failed and unverified payments send NOTHING and generate no certificate; an order that is paid in the delivery but unpaid in the database gets no certificate", async () => {
  for (const status of ["unpaid", "pending", "failed", null]) {
    const run = deliveryRun({ status });
    const outcome = await run.engine.processDelivery(run.deps, ORDER);
    assert.notEqual(outcome, "sent", String(status)); assert.equal(run.sent.length, 0, `${String(status)}: no email at all`);
  }
  const run = deliveryRun({ status: "paid", dbSeed: seed({ order: { payment_status: "unpaid" } }) });
  assert.equal(await run.engine.processDelivery(run.deps, ORDER), "sent");
  assert.equal(run.sent[0].attachments.length, 1, "only the MP3: the certificate loader re-checks the recorded payment itself");
});
await test("engine + real send(): a duplicate webhook / retry rebuilds the identical email (same bytes, same provider idempotency key), so the provider de-duplicates it", async () => {
  const one = deliveryRun({ overrides: certOk }), two = deliveryRun({ overrides: certOk });
  await one.engine.processDelivery(one.deps, ORDER); await two.engine.processDelivery(two.deps, ORDER);
  assert.deepEqual(one.sent[0], two.sent[0]);
  assert.match(one.sent[0].idempotencyKey, /-c[0-9a-f]{12}$/);
});

// ------------------------------------------------------------------ 9. the name endpoint
const UUID_A = "44444444-4444-4444-8444-444444444444";
function routeRun({ allow = true, failUpdate } = {}) {
  const db = makeDb({ music_orders: [{ id: UUID_A, supporter_name: null }] }, { fail: failUpdate });
  const ld = makeLoader({
    "@/lib/supabase/server": { createAdminClient: () => db.client },
    "@/lib/music/access/http": { authorizeRequest: async () => ({ ok: allow, via: allow ? "key" : "none", grant: null }), PRIVATE_HEADERS: { "Cache-Control": "private, no-store" } },
    "next/server": { NextResponse: { json: (body, init) => ({ body, status: init?.status ?? 200, headers: init?.headers }) } },
  });
  return { db, POST: ld.load("app/api/music/orders/[id]/supporter-name/route.ts").POST };
}
const post = (body, id = UUID_A) => [new Request(`http://x/api/music/orders/${id}/supporter-name`, { method: "POST", body: JSON.stringify(body) }), { params: { id } }];
await test("endpoint: needs the order's access key; a wrong key / unknown order / bad id all answer the same 404 and write nothing", async () => {
  const denied = routeRun({ allow: false });
  assert.equal((await denied.POST(...post({ name: "Ann" }))).status, 404);
  assert.equal((await routeRun().POST(...post({ name: "Ann" }, "not-a-uuid"))).status, 404);
  assert.ok(denied.db.calls.every((c) => c.mode !== "update"), "no write for an unauthorised caller");
  assert.equal(denied.db.tables.music_orders[0].supporter_name, null);
});
await test("endpoint: saves a cleaned name, blank = anonymous (NULL), rejects over-long input, writes only supporter_name", async () => {
  const r = routeRun();
  const ok = await r.POST(...post({ name: "  Ngozi   Adebayo " }));
  assert.equal(ok.status, 200); assert.equal(r.db.tables.music_orders[0].supporter_name, "Ngozi Adebayo");
  assert.deepEqual(Object.keys(r.db.tables.music_orders[0]).sort(), ["id", "supporter_name"], "nothing else on the order changed");
  assert.equal((await r.POST(...post({ name: "" }))).status, 200); assert.equal(r.db.tables.music_orders[0].supporter_name, null, "blank = anonymous");
  assert.equal((await r.POST(...post({ name: "x".repeat(41) }))).status, 400);
  assert.equal((await r.POST(...post({ other: 1 }))).status, 400);
  assert.equal((await r.POST(...post({ name: 5 }))).status, 400);
  assert.equal(r.db.tables.music_orders[0].supporter_name, null, "refused requests wrote nothing");
  assert.equal((await r.POST(...post({ name: "<b>Ann</b> \u{1F600}" }))).body.name, "bAnn/b", "no markup, no emoji");
});
await test("endpoint: before the migration is applied it says so (503) and the order is untouched; it is never part of checkout, payment or delivery", async () => {
  const r = routeRun({ failUpdate: ({ mode }) => (mode === "update" ? { code: "42703", message: 'column "supporter_name" of relation "music_orders" does not exist' } : null) });
  const res = await r.POST(...post({ name: "Ann" }));
  assert.equal(res.status, 503); assert.equal(res.body.code, "unavailable");
  const src = read("src/app/api/music/orders/[id]/supporter-name/route.ts");
  assert.ok(!/payment|fapshi|delivery|sendEmail|music_order_items|music_delivery_emails/i.test(src.replace(/^\s*\/\/.*$/gm, "")), "the route touches nothing of payment or delivery");
});

// ------------------------------------------------------------------ 10. the optional checkout field
await test("checkout: 'Name for Appreciation Certificate' is an OPTIONAL field (EN + FR), never required, 40 characters, separate from the contact details", () => {
  for (const [locale, label, placeholder] of [["en", "Name for Appreciation Certificate", "Enter your preferred name."], ["fr", "Nom pour le certificat de remerciement", "Saisissez le nom de votre choix."]]) {
    const ld = makeLoader({
      "@/components/LanguageProvider": { useLanguage: () => ({ locale, t: T[locale] }) },
      "lucide-react": new Proxy({}, { get: (_, n) => (p) => React.createElement("svg", { "data-i": String(n) }) }),
    });
    const C = ld.load("components/music/MusicSongCheckout.tsx").default;
    const html = renderToStaticMarkup(React.createElement(C, { song: { name: "S", artist: "A", image: null, unitPrice: 1500 }, currency: "XAF", quantity: 1, onQuantity() {}, name: "", phone: "", email: "", payPhone: "", supporterName: "", medium: "mobile money", onChange() {}, onMedium() {}, submitting: false, error: "", onSubmit() {}, onBack() {}, accent: "#F2B705" })).replace(/&#x27;/g, "'");
    assert.ok(html.includes(label), `${locale} label`); assert.ok(html.includes(`placeholder="${placeholder}"`), `${locale} placeholder`);
    const input = html.match(new RegExp(`<input[^>]*placeholder="${placeholder.replace(/[.]/g, "\\.")}"[^>]*>`))[0];
    assert.ok(!/\brequired\b/.test(input), "never required"); assert.match(input, /maxLength="40"/);
    assert.ok(html.indexOf("Full name") >= 0 || html.indexOf("Nom complet") >= 0);
    assert.ok(html.indexOf(label) > html.search(/type="email"/), "after the (required) delivery email");
    assert.match(html, /type="email"[^>]*required|required=""[^>]*type="email"/, "the delivery email is still required");
  }
});
await test("checkout: the name is sent AFTER the order exists, fire-and-forget, only for the song checkout, with the order's own access key, and never as part of the order request", () => {
  const store = read("src/components/music/MusicStorePage.tsx");
  const i = store.indexOf("`/api/music/orders/${data.id}/supporter-name`");
  assert.ok(i > store.indexOf('fetch("/api/music/orders"') && i < store.indexOf("startMobileMoneyPayment(data.id)"), "after order creation, before the payment starts");
  const call = store.slice(store.lastIndexOf("void fetch", i), store.indexOf(".catch(() => {});", i) + 20);
  assert.match(call, /^void fetch/); assert.match(call, /"x-order-key": data\.access_key/); assert.match(call, /\.catch\(\(\) => \{\}\)/); assert.ok(!/await/.test(call), "not awaited");
  const guard = store.slice(store.lastIndexOf("if (", i), i);
  assert.match(guard, /supporterName\.trim\(\) && cart\.length === 1 && cart\[0\]\.itemType === "song"/);
  const orderBody = store.slice(store.indexOf('fetch("/api/music/orders"'), store.indexOf("const data = await res.json();"));
  assert.ok(!/supporter/i.test(orderBody), "the order request itself is unchanged");
});

// ------------------------------------------------------------------ 11. the protected Music payment / delivery system is untouched
await test("protected: none of the payment, Fapshi, order, delivery-engine, email-template, token, download, receipt or access files changed (compared with the starting revision)", () => {
  const protectedFiles = [
    "src/lib/musicOrderPayment.ts", "src/lib/musicOrderPaymentBinding.ts", "src/lib/musicReceipt.ts", "src/lib/fapshi.ts", "src/lib/email/provider.ts", "src/lib/email/sendMusicOrderReceipt.ts",
    "src/lib/music/delivery/engine.ts", "src/lib/music/delivery/plan.ts", "src/lib/music/delivery/template.ts", "src/lib/music/delivery/token.ts", "src/lib/music/delivery/hooks.ts", "src/lib/music/delivery/email.ts",
    "src/app/api/music/orders/route.ts", "src/app/api/music/orders/[id]/route.ts", "src/app/api/music/orders/[id]/pay/route.ts", "src/app/api/music/orders/[id]/pay-status/route.ts", "src/app/api/music/orders/[id]/receipt-pdf/route.ts",
    "src/app/api/music/tracks/[id]/audio/route.ts", "src/app/m/[username]/receipt/[id]/page.tsx", "src/components/music/ReceiptPageView.tsx",
  ];
  const all = git(`ls-tree -r --name-only ${BASE}`).split("\n").filter(Boolean);
  const dynamic = all.filter((f) => /^(src\/lib\/music\/access\/|src\/app\/api\/music\/delivery\/|src\/app\/api\/customer\/music|src\/app\/api\/cron\/music|supabase\/migrations\/.*(music|2026-12-1[23]))/.test(f));
  const files = [...new Set([...protectedFiles, ...dynamic])].filter((f) => all.includes(f));
  assert.ok(files.length >= 30, `protected set found (${files.length})`);
  const quoted = files.map((f) => JSON.stringify(f)).join(" ");
  assert.equal(git(`diff --name-only ${BASE} -- ${quoted}`).trim(), "", "no protected file differs from the starting revision");
  assert.equal(git(`status --short -- ${quoted}`).trim(), "");
});
await test("protected: deps.ts changed ONLY inside send() (the single integration point); the store, claim, retry and verification code around it is the same", () => {
  const diff = git(`diff -U0 ${BASE} -- src/lib/music/delivery/deps.ts`).split("\n");
  const now = read("src/lib/music/delivery/deps.ts").split("\n");
  const start = now.findIndex((l) => l.startsWith("    async send(input) {")) + 1, end = now.findIndex((l, i) => i >= start && l === "    },") + 1;
  assert.ok(start > 0 && end > start);
  const hunks = diff.filter((l) => l.startsWith("@@")).map((l) => l.match(/\+(\d+)(?:,(\d+))?/)).map((m) => [Number(m[1]), Number(m[1]) + (m[2] === undefined ? 1 : Number(m[2])) - 1]);
  assert.ok(hunks.length >= 1); for (const [a, b] of hunks) assert.ok(a >= start && b <= end, `hunk ${a}-${b} is inside send() (${start}-${end})`);
  const removed = diff.filter((l) => /^-/.test(l) && !/^---/.test(l)).join("\n");
  assert.ok(!/fapshi|verifyFapshiPaid|claim|restart|release|complete|loadOrder|listDue|readFile|fileSize/.test(removed), "no delivery logic was removed");
  const added = diff.filter((l) => /^\+/.test(l) && !/^\+\+\+/.test(l)).join("\n");
  assert.match(added, /await import\("@\/lib\/music\/certificate\/attach"\)/); assert.match(added, /catch \(err\)/);
  for (const keep of ["to: message.to", "subject: message.subject", "attachments: message.attachments", "idempotencyKey: message.idempotencyKey", 'emailType: "music_delivery"']) assert.ok(added.includes(keep), keep);
});
await test("protected: MusicStorePage.tsx and MusicSongCheckout.tsx only GAIN the optional-name lines (no existing checkout, payment or polling line is removed or changed)", () => {
  for (const f of ["src/components/music/MusicStorePage.tsx", "src/components/music/MusicSongCheckout.tsx"]) {
    const d = git(`diff -U0 ${BASE} -- ${f}`).split("\n").filter((l) => /^[-+]/.test(l) && !/^(---|\+\+\+)/.test(l));
    const removed = d.filter((l) => l[0] === "-").map((l) => l.slice(1).trim());
    const added = d.filter((l) => l[0] === "+").map((l) => l.slice(1).trim()).join("\n");
    assert.ok(removed.every((l) => /Partial<\{ name: string; phone: string; email: string; payPhone: string \}>/.test(l)), `${f}: the only changed existing line is a prop type (${removed.join(" | ")})`);
    assert.ok(/supporterName|supporter-name/.test(added), f);
    assert.ok(!/fapshi|\/pay`|pay-status|isValidDeliveryEmail|placeOrder|startMobileMoneyPayment\(/.test(added.replace(/startMobileMoneyPayment\(data\.id\)/g, "")), `${f}: nothing about payment was added`);
  }
});
await test("no new dependency, no config, no tsbuildinfo, and the only SQL is the one additive supporter_name migration (not applied) + its read-only verify", () => {
  assert.equal(git(`diff --name-only ${BASE} -- package.json package-lock.json next.config.js next.config.mjs vercel.json tsconfig.tsbuildinfo`).trim(), "");
  const m = read("supabase/migrations/2027-01-20_music_supporter_name.sql");
  assert.match(m.split("\n")[0], /PROPOSED, NOT APPLIED\. FOR OWNER APPROVAL/);
  const sql = m.replace(/^--.*$/gm, "");
  assert.match(sql, /alter table public\.music_orders add column if not exists supporter_name text;/);
  assert.match(sql, /check \(supporter_name is null or char_length\(supporter_name\) <= 40\)/);
  assert.ok(!/\b(drop|delete|truncate|insert|update|grant|revoke)\b/i.test(sql.replace(/raise exception[^;]*;/g, "")), "additive only");
  assert.ok(!/not null|default/i.test(sql.replace(/is_nullable[^)]*\)/g, "").replace(/raise exception[^;]*;/g, "").replace(/is null/gi, "")), "nullable, no default");
  const v = read("supabase/support/2027-01-20_music_supporter_name.verify.sql").replace(/^--.*$/gm, "");
  assert.ok(!/\b(insert|update|delete|drop|alter|create|truncate|grant|revoke)\b/i.test(v.replace(/'[^']*'/g, "''")), "verify is read-only");
  const added = git(`diff --name-only --diff-filter=A ${BASE} -- supabase`).split("\n").filter(Boolean);
  const untracked = git("ls-files --others --exclude-standard -- supabase").split("\n").filter(Boolean);
  assert.deepEqual([...new Set([...added, ...untracked])].sort(), ["supabase/migrations/2027-01-20_music_supporter_name.sql", "supabase/support/2027-01-20_music_supporter_name.verify.sql"]);
});

console.log(`\nmusicCertificate: ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log("\nFAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
  process.exit(1);
}
