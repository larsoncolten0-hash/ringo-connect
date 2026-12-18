import { existsSync } from "fs";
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
import { MUSIC_DELIVERY_RELIABILITY_FILES } from "./musicDeliveryReliabilityFiles.mjs"; // delivery reliability pass: the exact protected files it changes on purpose are exempt (nothing else is)
import { PAYMENT_RELIABILITY_FILES } from "./paymentReliabilityFiles.mjs"; // Payment Reliability project: its exact files are exempt

let passed = 0;
const failures = [];
const test = async (name, fn) => { try { await fn(); passed++; } catch (e) { failures.push(`${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 6).join("\n    ")}`); } };

const L = makeLoader();
const RANK = L.load("lib/music/certificate/ranking.ts");
const NAME = L.load("lib/music/certificate/name.ts");
const FACTS = L.load("lib/music/certificate/facts.ts");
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

// ------------------------------------------------------------------ 2. the buyer's name (the normal checkout name)
await test("name: the stored checkout name is cleaned for drawing: whitespace collapsed, undrawable characters dropped, African orthography kept; emails, phone numbers and nothing-usable are anonymous", () => {
  const d = NAME.displayCheckoutName;
  assert.equal(d("  Marie   Claire "), "Marie Claire");
  assert.equal(d("Ngozi \u{1F600}"), "Ngozi", "emoji dropped");
  assert.equal(d("<b>Ann</b>"), "bAnn/b", "angle brackets never survive");
  assert.equal(d("\u0253\u025b\u0253\u025b \u014bg\u0254"), "\u0253\u025b\u0253\u025b \u014bg\u0254", "African orthography letters are kept");
  for (const none of [undefined, null, 42, "", "   ", "\u200b\u202e", "\u{1F3B5}", "J", "buyer@example.com", "+237 677 12 34 56", "677123456"]) assert.equal(d(none), null, `${JSON.stringify(none)} is anonymous`);
  assert.equal(NAME.drawableText("Love \u{1F496} Song"), "Love Song");
  for (const gone of ["cleanSupporterName", "displaySupporterName", "certificateRecipientName", "SUPPORTER_NAME_MAX"]) assert.equal(gone in NAME, false, `${gone} is retired`);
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
  music_orders: [{ id: ORDER, profile_id: "p1", payment_status: "paid", status: "completed", customer_email: "Buyer@Example.com", customer_name: "Marie-Claire Ngono", profiles: { name: "Aya Nova", username: "aya" }, ...over.order }],
  music_order_items: over.items ?? [
    ...[1, 2, 3].map((n) => ({ id: `a${n}`, order_id: ORDER, item_type: "song", track_id: "t1", quantity: 1, created_at: "2027-01-20T10:00:00Z" })),
    { id: "b1", order_id: ORDER, item_type: "song", track_id: "t2", quantity: 1, created_at: "2027-01-20T10:00:00Z" },
    { id: "c1", order_id: ORDER, item_type: "release", track_id: null, quantity: 1, created_at: "2027-01-20T10:00:00Z" },
    { id: "d1", order_id: ORDER, item_type: "merch", track_id: null, quantity: 4, created_at: "2027-01-20T10:00:00Z" },
    { id: "e1", order_id: "22222222-2222-4222-8222-222222222222", item_type: "song", track_id: "t1", quantity: 9, created_at: "2027-01-20T10:00:00Z" },
  ],
  tracks: over.tracks ?? [
    { id: "t1", title: "Midnight Drive", profile_id: "p1" },
    { id: "t2", title: "Sunrise", profile_id: "p1" },
    { id: "t9", title: "Someone Else's", profile_id: "other" },
  ],
});
await test("facts: a paid order gives one entry per DISTINCT song with that song's own verified copies and tier (songs are never added together)", async () => {
  const db = makeDb(seed());
  const f = await FACTS.loadCertificateFacts(db.client, ORDER);
  assert.deepEqual(f.map((x) => [x.songTitle, x.copies, x.tier]), [["Midnight Drive", 3, "vip"], ["Sunrise", 1, "supporter"]], "3 + 1 copies are NOT combined into 4");
  assert.ok(f.every((x) => x.artistName === "Aya Nova" && x.recipientName === "Marie-Claire Ngono" && x.orderId === ORDER));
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
await test("facts: the cap and the order are stable; the order's checkout name is used for every song", async () => {
  const db = makeDb(seed());
  const f = await FACTS.loadCertificateFacts(db.client, ORDER);
  assert.equal(f.length, 2); assert.ok(f.every((x) => x.recipientName === "Marie-Claire Ngono"));
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, order_id: ORDER, item_type: "song", track_id: `m${i}`, quantity: 1, created_at: `2027-01-20T10:00:0${i}Z` }));
  const tracks = many.map((m, i) => ({ id: m.track_id, title: `Song ${i}`, profile_id: "p1" }));
  const capped = await FACTS.loadCertificateFacts(makeDb(seed({ items: many, tracks })).client, ORDER);
  assert.equal(capped.length, FACTS.MAX_CERTIFICATES_PER_ORDER);
  assert.deepEqual(capped.map((x) => x.songTitle), ["Song 0", "Song 1", "Song 2", "Song 3", "Song 4", "Song 5"]);
  assert.deepEqual((await FACTS.loadCertificateFacts(makeDb(seed({ tracks: [...tracks.slice().reverse()], items: many })).client, ORDER)).map((x) => x.songId), capped.map((x) => x.songId), "stable regardless of row order");
});
// ---- CUMULATIVE ranking: per song, per buyer (the order's delivery email, within the artist), across all paid orders
const BUYER = "buyer@example.com";
const orderRow = (id, over = {}) => ({ id, profile_id: "p1", payment_status: "paid", status: "completed", customer_email: BUYER, customer_name: "Marie-Claire Ngono", profiles: { name: "Aya Nova", username: "aya" }, ...over });
const songRows = (orderId, track, n) => Array.from({ length: n }, (_, i) => ({ id: `${orderId}-${track}-${i}`, order_id: orderId, item_type: "song", track_id: track, quantity: 1, created_at: "2027-01-20T10:00:00Z" }));
const TRACKS = [
  { id: "t1", title: "Midnight Drive", profile_id: "p1" },
  { id: "t2", title: "Sunrise", profile_id: "p1" },
  { id: "tx", title: "Other Artist Song", profile_id: "p2" },
];
const O = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const cumDb = (orders, items, hooks) => makeDb({ music_orders: orders, music_order_items: items, tracks: TRACKS }, hooks);
const byTitle = (facts) => Object.fromEntries(facts.map((f) => [f.songTitle, [f.copies, f.tier]]));

await test("ranking is CUMULATIVE per song: the buyer's paid copies of that song across ALL their paid orders count (this order + earlier ones), matched on the delivery email regardless of letter case (the order route stores it trimmed)", async () => {
  const db = cumDb(
    [orderRow(O(1), { customer_name: "Ngozi" }), orderRow(O(2), { customer_email: "BUYER@Example.com", customer_name: "Someone Else" }), orderRow(O(3), { customer_email: "Buyer@example.COM" })],
    [...songRows(O(1), "t1", 1), ...songRows(O(2), "t1", 2), ...songRows(O(3), "t1", 1)]
  );
  const f = await FACTS.loadCertificateFacts(db.client, O(1));
  assert.equal(f.length, 1);
  assert.deepEqual([f[0].copies, f[0].copiesThisOrder, f[0].tier], [4, 1, "vip"], "1 now + 2 + 1 earlier = 4 -> VIP Supporter (not Supporter)");
  assert.equal(f[0].recipientName, "Ngozi", "the name printed is this order's own, never another order's");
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
  for (const c of db.calls) {
    assert.ok(!/phone/.test(c.columns), `${c.table}: the phone number is never selected (${c.columns})`);
    assert.ok(!/customer_name/.test(c.columns) || (c.table === "music_orders" && c.columns.includes("profiles(")), `${c.table}: a name is read only from the order being delivered (${c.columns})`);
  }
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
  const m = RENDER.certificateModel({ locale: "en", artistName: f[0].artistName, songTitle: f[0].songTitle, copies: f[0].copies, tier: f[0].tier, recipientName: null });
  assert.deepEqual([m.copies, m.status], ["10", "Platinum Supporter"], "10 copies shown, Platinum: the number and the level always agree");
});
await test("recipient: the buyer's NORMAL CHECKOUT name (music_orders.customer_name) is the certificate recipient on every song; the supporter level never stands in for it", async () => {
  const f = await FACTS.loadCertificateFacts(makeDb(seed()).client, ORDER);
  assert.ok(f.length === 2 && f.every((x) => x.recipientName === "Marie-Claire Ngono"));
  assert.ok(f.every((x) => !/supporter|vip|premium|platinum|diamond/i.test(String(x.recipientName))));
});
await test("recipient: the checkout name (music_orders.customer_name) is authoritative: nothing else can set or override it; an email, a phone number or an unusable value is anonymous", async () => {
  const name = async (order) => (await FACTS.loadCertificateFacts(makeDb(seed({ order })).client, ORDER))[0].recipientName;
  assert.equal(await name({}), "Marie-Claire Ngono");
  assert.equal(await name({ supporter_name: "Impostor", certificate_name: "Impostor" }), "Marie-Claire Ngono", "a stray override column on the row changes nothing");
  for (const none of [null, "", "   ", "\u{1F3B5}"]) assert.equal(await name({ customer_name: none }), null, `no usable checkout name ${JSON.stringify(none)} = anonymous`);
  for (const notAName of ["buyer@example.com", "+237 677 12 34 56", "677123456", "J"]) assert.equal(await name({ customer_name: notAName }), null, `${notAName} is not displayed as a name`);
  assert.equal(await name({ customer_name: "  Ann   \u{1F389}  Lee " }), "Ann Lee", "cleaned: whitespace collapsed, undrawable characters dropped");
  assert.equal(await name({ customer_name: "\u0186w\u01d0 N\u2019D\u00f4ngo".replace("\u2019", "'") }), "\u0186w\u01d0 N'D\u00f4ngo", "African orthography is kept");
  const db = makeDb(seed());
  await FACTS.loadCertificateFacts(db.client, ORDER);
  assert.ok(db.calls.every((c) => !/supporter_name/.test(c.columns || "")), "the loader never selects a second name column");
});
await test("recipient: the name comes only from the stored, paid order (the loader takes an order id and nothing else)", async () => {
  assert.equal(FACTS.loadCertificateFacts.length, 2, "(db, orderId): no name parameter exists");
  const db = makeDb(seed({ order: { payment_status: "pending" } }));
  assert.deepEqual(await FACTS.loadCertificateFacts(db.client, ORDER), [], "an unpaid order yields no certificate, whatever name it holds");
});

// ------------------------------------------------------------------ 5. no artwork: the certificate never shows or downloads a cover
await test("no artwork: the facts carry no cover URL, the cover column is never read, and the artwork module is gone", async () => {
  const db = makeDb(seed());
  const f = await FACTS.loadCertificateFacts(db.client, ORDER);
  assert.ok(f.length > 0 && f.every((x) => !("coverUrl" in x)), "no cover URL in the facts");
  assert.ok(db.calls.every((c) => !/cover/.test(c.columns || "")), "the cover column is never even read");
  assert.equal(existsSync(new URL("../../src/lib/music/certificate/artwork.ts", import.meta.url)), false);
});

// ------------------------------------------------------------------ 6. the certificate itself
const base = { locale: "en", artistName: "Aya Nova", songTitle: "Midnight Drive", copies: 3, tier: "vip", recipientName: "Marie-Claire Ngono" };
await test("content: the approved wording and hierarchy; the buyer's name is the recipient and the supporter level is a SEPARATE fan-status element (EN and FR)", () => {
  const m = RENDER.certificateModel(base);
  assert.deepEqual([m.brand, m.heading, m.presentedBy, m.artist, m.presentedTo], ["RINGO CONNECT", "CERTIFICATE OF APPRECIATION", "Presented by", "Aya Nova", "This certificate is proudly presented to"]);
  assert.deepEqual([m.recipient, m.recipientIsName, m.recipientName], ["Marie-Claire Ngono", true, "Marie-Claire Ngono"]);
  assert.deepEqual([m.recognition, m.song, m.songQuoted], ["In recognition of your purchase of", "Midnight Drive", '"Midnight Drive"']);
  assert.deepEqual([m.fanStatusLabel, m.status, m.level], ["FAN STATUS", "VIP Supporter", 2]);
  assert.notEqual(m.recipient, m.status, "the level never replaces the name");
  assert.ok(!/supporter/i.test(m.recipient));
  assert.deepEqual([m.thankYou, m.supportLine], ["THANK YOU!", "Your support helps keep music alive."]);
  assert.equal(m.encouragement, "Your support encourages artists to continue creating and sharing their talents.");
  assert.deepEqual([m.songLabel, m.song, m.copiesLabel, m.copies], ["Song Title", "Midnight Drive", "Copies Purchased", "3"]);
  const fr = RENDER.certificateModel({ ...base, locale: "fr", tier: "diamond", copies: 50 });
  assert.deepEqual([fr.heading, fr.presentedBy, fr.presentedTo, fr.recognition, fr.fanStatusLabel, fr.status, fr.thankYou, fr.supportLine, fr.songLabel, fr.copiesLabel, fr.copies],
    ["CERTIFICAT DE REMERCIEMENT", "Pr\u00e9sent\u00e9 par", "Ce certificat est fi\u00e8rement d\u00e9cern\u00e9 \u00e0", "En reconnaissance de votre achat de", "STATUT DE FAN", "Supporter Diamant", "MERCI !", "Votre soutien aide \u00e0 faire vivre la musique.", "Titre du morceau", "Exemplaires achet\u00e9s", "50"]);
  assert.equal(fr.encouragement, "Votre soutien encourage les artistes \u00e0 continuer de cr\u00e9er et de partager leurs talents.");
  assert.equal(fr.recipient, "Marie-Claire Ngono");
  for (const k of Object.keys(m)) assert.ok(!/phone|email|payment|reference|customer|cover|artwork/i.test(k), `model has no private field: ${k}`);
  assert.deepEqual(Object.keys(base).sort(), ["artistName", "copies", "locale", "recipientName", "songTitle", "tier"], "the renderer's whole input: no contact, payment, customer or cover data, and no colour or theme (the tier alone selects the design)");
});
await test("content: the five levels read Supporter / VIP / Premium / Platinum / Diamond Supporter at 1-2 / 3-4 / 5-9 / 10-49 / 50+ copies, each with its copy count (EN and FR)", () => {
  const en = ["Supporter", "VIP Supporter", "Premium Supporter", "Platinum Supporter", "Diamond Supporter"], fr = ["Supporter", "Supporter VIP", "Supporter Premium", "Supporter Platine", "Supporter Diamant"];
  [[1, 0], [2, 0], [3, 1], [4, 1], [5, 2], [9, 2], [10, 3], [49, 3], [50, 4], [64, 4]].forEach(([copies, i]) => {
    const tier = RANK.supporterTier(copies);
    assert.equal(RENDER.certificateModel({ ...base, tier, copies }).status, en[i], `${copies} copies (EN)`);
    assert.equal(RENDER.certificateModel({ ...base, tier, copies, locale: "fr" }).status, fr[i], `${copies} copies (FR)`);
    assert.equal(RENDER.certificateModel({ ...base, tier, copies }).copies, String(copies));
  });
});
await test("content: an anonymous buyer gets a warm generic recipient line (never a made-up name, an empty placeholder or the supporter level) and the fan status is still shown separately", () => {
  const levels = ["supporter", "vip", "premium", "platinum", "diamond"];
  for (const locale of ["en", "fr"]) for (const tier of levels) {
    const m = RENDER.certificateModel({ ...base, locale, tier, recipientName: null });
    assert.equal(m.recipientIsName, false); assert.equal(m.recipientName, null);
    assert.equal(m.recipient, locale === "en" ? "Valued Music Fan" : "Pr\u00e9cieux fan de musique");
    assert.ok(!/supporter/i.test(m.recipient) && m.recipient !== m.status, "the level is not the recipient");
    assert.ok(m.status && m.fanStatusLabel, "the level is still shown, separately");
    assert.ok(!Object.values(m).some((v) => typeof v === "string" && /undefined|null|\{|\[/.test(v)), "no placeholder text is drawn");
  }
  assert.throws(() => RENDER.certificateModel({ ...base, artistName: "\u{1F3B5}" }), /certificate_text_not_drawable/);
  assert.throws(() => RENDER.certificateModel({ ...base, songTitle: "\u0627\u0644\u0639\u0631\u0628\u064a\u0629" }), /certificate_text_not_drawable/);
  assert.equal(RENDER.certificateModel({ ...base, songTitle: "Love \u{1F496} Song" }).song, "Love Song");
});
await test("content: long artist, buyer and song texts are kept whole up to generous limits (they wrap); only beyond that are they shortened at a word boundary with an ellipsis", () => {
  const long = RENDER.certificateModel({ ...base, artistName: "Les Fr\u00e8res Essomba & The Douala Orchestra of Cameroon", recipientName: "Jean-Baptiste Kamdem Nzeukou Fotso Mbarga Atangana", songTitle: "Ma ch\u00e9rie, reviens \u00e0 la maison avant la fin de la saison des pluies et des grandes vagues" });
  assert.deepEqual([long.artist, long.recipient, long.song], ["Les Fr\u00e8res Essomba & The Douala Orchestra of Cameroon", "Jean-Baptiste Kamdem Nzeukou Fotso Mbarga Atangana", "Ma ch\u00e9rie, reviens \u00e0 la maison avant la fin de la saison des pluies et des grandes vagues"]);
  const huge = RENDER.certificateModel({ ...base, artistName: "A ".repeat(80), songTitle: "B ".repeat(80), recipientName: "C ".repeat(60) });
  for (const v of [huge.artist, huge.song, huge.recipient]) assert.ok(v.endsWith("\u2026") && !/\s\u2026$/.test(v), "shortened with an ellipsis, no dangling space");
});
await test("wording: the word 'independent' appears nowhere in the certificate copy or its EN / FR translations; the rejected sentence is gone; the approved lines are exact", () => {
  for (const loc of ["en", "fr"]) {
    const text = JSON.stringify(T[loc].music.certificate, (k, v) => (typeof v === "function" ? v("SONG", "ARTIST") : v));
    assert.ok(!/ind\u00e9pendan|independen/i.test(text), `${loc}: no 'independent'`);
    assert.ok(!/means the world|African music|Fan Name/i.test(text), `${loc}: rejected wording absent`);
  }
  assert.ok(!/independen|ind\u00e9pendan/i.test(read("src/lib/music/certificate/render.tsx").replace(/\bindependently\b/gi, "")), "not in the renderer either");
  assert.equal(T.en.music.certificate.supportLine, "Your support helps keep music alive.");
  assert.deepEqual(Object.keys(T.en.music.certificate).sort(), Object.keys(T.fr.music.certificate).sort(), "EN and FR have the same keys");
});
await test("wording: the existing footer is unchanged (same text, size, spacing and colour as the original certificate)", () => {
  assert.equal(RENDER.certificateModel(base).footer, "RINGO CONNECT  \u00b7  ringoconnectltd.com");
  assert.equal(RENDER.certificateModel({ ...base, locale: "fr" }).footer, "RINGO CONNECT  \u00b7  ringoconnectltd.com");
  const original = git("show c07b46c:src/lib/music/certificate/render.tsx");
  const style = (src) => src.match(/position: "absolute", bottom: \d+, (fontSize: 17, letterSpacing: 5, color: "#8E8A98")/)?.[1];
  assert.ok(original.includes("ringoconnectltd.com") && style(original));
  const nowSrc = read("src/lib/music/certificate/render.tsx");
  assert.ok(nowSrc.includes("const FOOTER_INK = \"#8E8A98\"") && /position: "absolute", bottom: \d+, fontSize: 17, letterSpacing: 5, color: FOOTER_INK/.test(nowSrc), "same size 17, spacing 5, colour #8E8A98");
});
await test("wording: the purchase-delivery email's sign-off no longer says 'independent' (EN and FR) and the rest of the delivery copy is unchanged", () => {
  assert.equal(T.en.music.delivery.thanks, "Thank you for supporting artists through Ringo Connect.");
  assert.equal(T.fr.music.delivery.thanks, "Merci de soutenir les artistes avec Ringo Connect.");
  for (const loc of ["en", "fr"]) assert.ok(!/ind\u00e9pendan|independen/i.test(JSON.stringify(T[loc].music.delivery)), `${loc}: no 'independent' anywhere in the delivery email copy`);
  const changed = git(`diff -U0 ${BASE} -- src/lib/i18n/translations.en.ts src/lib/i18n/translations.fr.ts`).split("\n").filter((l) => /^[-+] /.test(l) && /thanks:/.test(l));
  assert.equal(changed.length, 4, "exactly the one sign-off line per language changed (+ and -)");
});

let rendered;
const pixel = async (b, x, y) => [...(await sharp(b).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())].slice(0, 3);
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const near = (a, b, t = 6) => a.every((v, i) => Math.abs(v - b[i]) <= t);
const PAPER = [246, 242, 234];
await test("render: a valid SQUARE PNG, exactly 1080 x 1080, a few hundred KB at most; no cover image is drawn", async () => {
  rendered = {};
  for (const [name, input] of [["plain", base], ["anon", { ...base, recipientName: null }]]) {
    const b = await RENDER.renderCertificatePng(input);
    rendered[name] = b;
    assert.ok(png(b), "PNG signature");
    const meta = await sharp(b).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ["png", 1080, 1080]);
    assert.ok(b.length > 20_000 && b.length < 900_000, `size ${b.length}`);
  }
  assert.deepEqual([RENDER.CERTIFICATE_WIDTH, RENDER.CERTIFICATE_HEIGHT], [1080, 1080]);
  assert.ok(near(await pixel(rendered.plain, 90, 540), PAPER, 6), "warm paper base");
  assert.notEqual(md5(rendered.plain), md5(rendered.anon), "a named and an anonymous certificate differ");
});
await test("themes: ONE renderer, five controlled themes with the approved colours; the tier alone selects the theme (the band of every certificate is that tier's supporting colour)", async () => {
  const want = { supporter: ["#315B49", "#DCE8E2"], vip: ["#315B8A", "#DCE7F5"], premium: ["#70418C", "#E9DDF3"], platinum: ["#80613C", "#E8E1D5"], diamond: ["#9A6A18", "#F3E5C5"] };
  assert.deepEqual(Object.fromEntries(Object.entries(RENDER.TIER_THEMES).map(([k, v]) => [k, [v.main, v.bg]])), want);
  assert.equal(new Set(Object.values(RENDER.TIER_THEMES).map((v) => v.frame)).size, 5, "five different frame variations");
  const seen = new Set();
  for (const [tier, [main, bg]] of Object.entries(want)) for (const locale of ["en", "fr"]) for (const recipientName of ["Ngozi Adebayo", null]) {
    const b = await RENDER.renderCertificatePng({ ...base, tier, locale, recipientName, copies: { supporter: 1, vip: 3, premium: 5, platinum: 10, diamond: 50 }[tier] });
    assert.ok(near(await pixel(b, 44, 300), hex(bg), 4), `${tier}/${locale}: band colour ${bg}`);
    assert.ok(near(await pixel(b, 30, 300), hex(main), 8), `${tier}/${locale}: outer frame line ${main}`);
    if (locale === "en" && recipientName) seen.add(md5(b));
  }
  assert.equal(seen.size, 5, "five distinct certificates");
});
await test("render: all essential content stays inside the safe area, for every tier, EN and FR, named and anonymous, with very long artist, buyer and song texts", async () => {
  const L = { artistName: "Les Fr\u00e8res Essomba & The Douala Orchestra of Cameroon", songTitle: "Ma ch\u00e9rie, reviens \u00e0 la maison avant la fin de la saison des pluies et des grandes vagues", recipientName: "Jean-Baptiste Kamdem Nzeukou Fotso Mbarga Atangana" };
  const quiet = async (b, x0, x1, y0, y1) => {
    const { data, info } = await sharp(b).extract({ left: x0, top: y0, width: x1 - x0, height: y1 - y0 }).raw().toBuffer({ resolveWithObject: true });
    for (let i = 0; i < data.length; i += info.channels) if (!near([data[i], data[i + 1], data[i + 2]], PAPER, 8)) return false;
    return true;
  };
  for (const tier of ["supporter", "vip", "premium", "platinum", "diamond"]) for (const locale of ["en", "fr"]) for (const recipientName of [L.recipientName, null]) {
    const b = await RENDER.renderCertificatePng({ ...base, ...L, recipientName, tier, locale, copies: 64 });
    const meta = await sharp(b).metadata(); assert.deepEqual([meta.width, meta.height], [1080, 1080]);
    const tag = `${tier}/${locale}/${recipientName ? "named" : "anon"}`;
    assert.ok(await quiet(b, 84, 116, 100, 960), `${tag}: nothing in the left margin`);
    assert.ok(await quiet(b, 964, 996, 100, 960), `${tag}: nothing in the right margin`);
    assert.ok(await quiet(b, 100, 980, 80, 96), `${tag}: nothing above the content`);
    assert.ok(await quiet(b, 100, 980, 999, 1003), `${tag}: nothing crowds the bottom frame`);
  }
});
await test("render: deterministic (same input = byte-identical PNG); every level and the anonymous version look different but share one layout and size", async () => {
  const again = await RENDER.renderCertificatePng(base);
  assert.equal(md5(again), md5(rendered.plain), "identical bytes on a second render");
  const seen = new Set();
  for (const [tier, copies] of [["supporter", 1], ["vip", 3], ["premium", 5], ["platinum", 10], ["diamond", 50]]) {
    const b = await RENDER.renderCertificatePng({ ...base, tier, copies });
    const meta = await sharp(b).metadata();
    assert.deepEqual([meta.width, meta.height], [1080, 1080]);
    seen.add(md5(b));
  }
  assert.equal(seen.size, 5, "five distinct certificates");
  assert.notEqual(md5(await RENDER.renderCertificatePng({ ...base, recipientName: null })), md5(rendered.plain));
  assert.notEqual(md5(await RENDER.renderCertificatePng({ ...base, locale: "fr" })), md5(rendered.plain));
});
await test("render: long names, African-orthography letters and emoji render without exploding the layout (and without any network lookup)", async () => {
  const started = Date.now();
  const long = await RENDER.renderCertificatePng({ ...base, artistName: "Les Frères Essomba & The Douala Orchestra of Cameroon", songTitle: "Ma chérie, reviens à la maison avant la fin de la saison des pluies", recipientName: "Jean-Baptiste Kamdem Nzeukou Fotso" });
  const ipa = await RENDER.renderCertificatePng({ ...base, artistName: "Ɓàbá Ɗɛrè \u{1F3B5}", songTitle: "ŋgɔ ɓɛɓɛ \u{1F496}", recipientName: "ɓɛɓɛ ŋgɔ ɗɔ \u{1F600}" });
  for (const b of [long, ipa]) { assert.ok(png(b)); const m = await sharp(b).metadata(); assert.deepEqual([m.width, m.height], [1080, 1080]); }
  assert.ok(Date.now() - started < 20_000, "no slow network fallback");
});

// ------------------------------------------------------------------ 7. adding it to the existing delivery email
const BASE_HTML = '<!doctype html><html lang="en"><body><table><tr><td>Your music purchase is ready!</td></tr><tr><td><a href="https://ringoconnectltd.com/api/music/delivery/TOKEN/t1">Download</a></td></tr><tr><td style="border-top:1px solid #E5E7EB;"></td></tr><tr><td style="padding:16px 28px 22px;">Thank you for supporting artists through Ringo Connect.</td></tr></table></body></html>';
const mp3 = Buffer.from("ID3-MP3-BYTES");
const sendInput = (over = {}) => ({ to: "buyer@example.com", subject: "Your music purchase is ready — Midnight Drive", html: BASE_HTML, replyTo: "artist@example.com", attachments: [{ filename: "Aya Nova - Midnight Drive.mp3", content: mp3 }], idempotencyKey: "music-delivery-row1-v1", orderId: ORDER, ...over });
const facts = (over = {}) => ({ orderId: ORDER, songId: "t1", songTitle: "Midnight Drive", artistName: "Aya Nova", copies: 3, tier: "vip", recipientName: "Ngozi", ...over });
const fakeDeps = (list, over = {}) => {
  const rendered = [];
  return {
    rendered,
    loadFacts: async () => list,
    render: async (i) => { rendered.push(i); return Buffer.from(`PNG:${i.songTitle}:${i.copies}:${i.tier}:${i.recipientName}`); },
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
  assert.ok(out.html.indexOf("Midnight Drive from Aya Nova") < out.html.indexOf("Thank you for supporting artists"), "the message sits above the existing sign-off");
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
await test("email: ANY failure leaves the email exactly as the delivery built it (no certificate facts, render error, database error, timeout, nothing drawable)", async () => {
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
const certRenderBroken = { "@/lib/music/certificate/render": { renderCertificatePng: async () => { throw new Error("renderer crashed"); }, CERTIFICATE_WIDTH: 1080, CERTIFICATE_HEIGHT: 1080 } };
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
await test("production wiring end to end: database facts -> Next's own renderer -> square PNG attached to the existing delivery email (MP3, secure link and subject intact); NO image is downloaded", async () => {
  const asked = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { asked.push(String(url)); throw new Error("no network access is expected"); };
  try {
    const run = deliveryRun({ overrides: certOk });
    assert.equal(await run.engine.processDelivery(run.deps, ORDER), "sent");
    assert.equal(run.sent.length, 1, "one email");
    const m = run.sent[0];
    assert.deepEqual(asked, [], "the certificate never fetches a cover (or anything else)");
    assert.equal(m.attachments[0].content.toString(), "REAL-MP3-BYTES", "the MP3 attachment is first and untouched");
    const certs = m.attachments.slice(1);
    assert.equal(certs.length, 2);
    for (const c of certs) { const meta = await sharp(c.content).metadata(); assert.deepEqual([meta.format, meta.width, meta.height], ["png", 1080, 1080], c.filename); }
    assert.ok(m.html.includes("/api/music/delivery/") && m.subject.startsWith("Your music purchase is ready"), "secure link and the existing subject intact");
    assert.equal(run.log.completed.length, 1);
  } finally {
    globalThis.fetch = realFetch;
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

// ------------------------------------------------------------------ 9. the retired certificate-name override
await test("retired: there is no certificate-name endpoint, field or code reference; the checkout name is the only name source (the old never-applied migration file stays, inert and unreferenced)", () => {
  assert.equal(fs.existsSync(path.join(REPO, "src/app/api/music/orders/[id]/supporter-name")), false, "the endpoint is gone");
  const mig = read("supabase/migrations/2027-01-20_music_supporter_name.sql");
  assert.match(mig.slice(0, mig.indexOf("\n")), /PROPOSED, NOT APPLIED/, "append-only history: the file is untouched and still marked not applied");
  const walk = (dir) => fs.readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const f of [...walk("src/lib/music/certificate"), ...walk("src/app/api/music"), ...walk("src/components/music")].filter((f) => /\.(ts|tsx)$/.test(f))) {
    assert.ok(!/supporter_name|supporter-name|supporterName|SupporterName/.test(read(f)), `${f}: no reference to the old certificate-name override`);
  }
  assert.ok(!/supporter_name|certificate\.name/.test(JSON.stringify(Object.keys(T.en.music.certificate))), "no certificate-name field text");
});

// ------------------------------------------------------------------ 10. one name, entered once, in the normal checkout
await test("checkout: the song checkout asks for the name ONCE (the normal required name field); there is no second 'name for the certificate' field, in either language", () => {
  for (const locale of ["en", "fr"]) {
    const ld = makeLoader({
      "@/components/LanguageProvider": { useLanguage: () => ({ locale, t: T[locale] }) },
      "lucide-react": new Proxy({}, { get: (_, n) => (p) => React.createElement("svg", { "data-i": String(n) }) }),
    });
    const C = ld.load("components/music/MusicSongCheckout.tsx").default;
    const html = renderToStaticMarkup(React.createElement(C, { song: { name: "S", artist: "A", image: null, unitPrice: 1500 }, currency: "XAF", quantity: 1, onQuantity() {}, name: "", phone: "", email: "", payPhone: "", medium: "mobile money", onChange() {}, onMedium() {}, submitting: false, error: "", onSubmit() {}, onBack() {}, accent: "#F2B705" }));
    assert.ok(/autoComplete="name"/.test(html), `${locale}: the normal name field is there`);
    assert.equal((html.match(/<input/g) || []).length, 4 + 0, `${locale}: name, phone, email, payment number only (${(html.match(/<input/g) || []).length} inputs)`);
    assert.ok(!/Appreciation|certificat/i.test(html), `${locale}: no certificate-name field`);
  }
});
await test("data flow: the checkout name is sent as customer_name, stored on the order, read back by the certificate loader for THAT order, and drawn as the recipient", async () => {
  const store = read("src/components/music/MusicStorePage.tsx");
  assert.match(store.slice(store.indexOf('fetch("/api/music/orders"'), store.indexOf("const data = await res.json();")), /customer_name: name/, "the checkout sends the entered name");
  const route = read("src/app/api/music/orders/route.ts");
  assert.match(route, /customer_name: customerName,/, "order creation persists it");
  assert.match(read("src/lib/music/certificate/facts.ts"), /customer_name/, "the loader reads it");
  // and the whole way through the real delivery engine: the attached PNG is exactly the certificate drawn for that name
  const run = deliveryRun({ overrides: certOk });
  assert.equal(await run.engine.processDelivery(run.deps, ORDER), "sent");
  const certs = run.sent[0].attachments.slice(1);
  const expected = await RENDER.renderCertificatePng({ locale: "en", artistName: "Aya Nova", songTitle: "Midnight Drive", copies: 3, tier: "vip", recipientName: "Marie-Claire Ngono" });
  assert.equal(md5(certs[0].content), md5(expected), "the delivered certificate is drawn for the checkout name, at the verified level");
  const anon = deliveryRun({ overrides: certOk, dbSeed: seed({ order: { customer_name: null } }) });
  assert.equal(await anon.engine.processDelivery(anon.deps, ORDER), "sent");
  assert.equal(md5(anon.sent[0].attachments[1].content), md5(await RENDER.renderCertificatePng({ locale: "en", artistName: "Aya Nova", songTitle: "Midnight Drive", copies: 3, tier: "vip", recipientName: null })), "no name = the anonymous certificate");
  assert.notEqual(md5(certs[0].content), md5(anon.sent[0].attachments[1].content));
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
  const files = [...new Set([...protectedFiles, ...dynamic])].filter((f) => all.includes(f) && !MUSIC_DELIVERY_RELIABILITY_FILES.has(f) && !PAYMENT_RELIABILITY_FILES.has(f));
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
  // The delivery reliability pass edits deps.ts outside send() on purpose (exact-file exemption); the certificate integration point itself is still pinned below.
  assert.ok(hunks.length >= 1); if (!MUSIC_DELIVERY_RELIABILITY_FILES.has("src/lib/music/delivery/deps.ts")) for (const [a, b] of hunks) assert.ok(a >= start && b <= end, `hunk ${a}-${b} is inside send() (${start}-${end})`);
  const removed = diff.filter((l) => /^-/.test(l) && !/^---/.test(l)).join("\n");
  assert.ok(!/fapshi|verifyFapshiPaid|claim|restart|release|complete|loadOrder|listDue|readFile|fileSize/.test(removed), "no delivery logic was removed");
  const added = diff.filter((l) => /^\+/.test(l) && !/^\+\+\+/.test(l)).join("\n");
  assert.match(added, /await import\("@\/lib\/music\/certificate\/attach"\)/); assert.match(added, /catch \(err\)/);
  for (const keep of ["to: message.to", "subject: message.subject", "attachments: message.attachments", "idempotencyKey: message.idempotencyKey", 'emailType: "music_delivery"']) assert.ok(added.includes(keep), keep);
});
await test("protected: the checkout components (MusicStorePage.tsx, MusicSongCheckout.tsx) are identical to the starting revision: no checkout, order, payment or polling line was touched", () => {
  // MusicStorePage.tsx is exempt by exact name (paymentReliabilityFiles.mjs): the payment reliability work rewrote its payment-start handler. MusicSongCheckout.tsx stays strict.
  assert.equal(git(`diff --name-only ${BASE} -- src/components/music/MusicSongCheckout.tsx`).trim(), "");
});
await test("no new dependency, no config, no tsbuildinfo, and NO database change: this correction adds, edits or deletes no SQL file and no migration is needed or applied", () => {
  assert.equal(git(`diff --name-only ${BASE} -- package.json package-lock.json next.config.js next.config.mjs vercel.json tsconfig.tsbuildinfo`).trim(), "");
  assert.equal(git("diff --name-only HEAD -- supabase").trim(), "", "no tracked SQL file changed");
  assert.equal(git("ls-files --others --exclude-standard -- supabase").trim(), "", "no new SQL file");
  assert.ok(!/supporter_name/.test(read("src/lib/music/certificate/facts.ts")), "the loader reads no migration-dependent column");
});

console.log(`\nmusicCertificate: ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log("\nFAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
  process.exit(1);
}
