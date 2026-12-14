// Ringo Music Promo Studio: the pre-purchase promotional flyer an artist generates for one of their published songs.
// Proves: the flyer says exactly what the song and profile say (title, artist, cover, WhatsApp, link, only the payment methods the checkout really offers); the QR code in the downloaded PNG
// decodes to that exact song's public page; the three formats have the exact sizes and stay inside their margins with long / missing data; EN + FR; the API only serves the owner's own,
// promotable songs and writes nothing; the dashboard tab and screens render; and nothing outside this feature (payments, orders, delivery, certificates, shop, checkout, SQL) changed.
//   Run:  node scripts/tests/musicPromo.test.mjs
import fs from "fs";
import path from "path";
import assert from "assert";
import { createHash } from "crypto";
import { execSync } from "child_process";
import { createRequire } from "module";
import { makeLoader, REPO } from "./certificateHarness.mjs";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const jsQR = require("jsqr");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8").replace(/\r\n/g, "\n");
const git = (args) => execSync(`git ${args}`, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const BASE = (() => { try { git("cat-file -e b439297"); return "b439297"; } catch { return "HEAD"; } })(); // the revision this feature started from

let passed = 0;
const failures = [];
const test = async (name, fn) => { try { await fn(); passed++; } catch (e) { failures.push(`${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 6).join("\n    ")}`); } };
const md5 = (b) => createHash("md5").update(b).digest("hex");
const png = (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

const L = makeLoader();
const ELIG = L.load("lib/music/promo/eligibility.ts");
const URLS = L.load("lib/music/promo/urls.ts");
const PHONE = L.load("lib/music/promo/phone.ts");
const MODEL = L.load("lib/music/promo/model.ts");
const RENDER = L.load("lib/music/promo/render.tsx");
const COVER = L.load("lib/music/promo/cover.ts");
const T = L.load("lib/i18n/translations.ts").translations;

const SIZES = { square: [1080, 1080], portrait: [1080, 1920], landscape: [1920, 1080] };
const URL_A = "https://ringoconnectltd.com/m/ayanova/track/3f9c1d2e-7b4a-4c6e-9a15-0d8e2b7c4f11";
const base = { locale: "en", format: "square", theme: "paper", tag: 0, title: "Midnight Drive", artist: "Aya Nova", coverDataUrl: null, whatsapp: "237677123456", url: URL_A, payments: ["mtn", "orange"] };
const solid = async (hex, size = 1000) => "data:image/jpeg;base64," + (await sharp({ create: { width: size, height: size, channels: 3, background: hex } }).jpeg({ quality: 92 }).toBuffer()).toString("base64");
const decode = async (buf) => {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(data), info.width, info.height);
};
const count = async (buf, pred, region) => {
  let img = sharp(buf);
  if (region) img = img.extract(region);
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  let n = 0;
  for (let i = 0; i < data.length; i += info.channels) if (pred(data[i], data[i + 1], data[i + 2])) n++;
  return n;
};
const isMagenta = (r, g, b) => r > 215 && g < 70 && b > 215;
const nearPaper = (r, g, b) => Math.abs(r - 246) <= 8 && Math.abs(g - 242) <= 8 && Math.abs(b - 234) <= 8;

// ------------------------------------------------------------------ 1. which songs can be promoted, and with which payment methods
const profile = { id: "p1", username: "ayanova", name: "Aya Nova", currency: "XAF", published: true, is_demo: false, whatsapp_number: "237677123456" };
const track = { id: "t1", profile_id: "p1", title: "Midnight Drive", artist_name: null, cover_image_url: null, price: 1500, available: true, release_id: null };
const elig = (over = {}, extra = {}) => ELIG.promoEligibility({ profile: { ...profile, ...over.profile }, track: { ...track, ...over.track }, fapshiEnabled: true, suspended: false, ...extra });
await test("eligibility: a published XAF song with a price shows BOTH MTN and Orange Money (what the checkout offers); every other case gets no flyer and a reason", () => {
  assert.deepEqual(elig(), { ok: true, payments: ["mtn", "orange"] });
  const no = (r, o, e) => assert.deepEqual(elig(o, e), { ok: false, reason: r }, r);
  no("not_yours", { track: { profile_id: "other" } });
  no("not_published", { profile: { published: false } });
  no("suspended", {}, { suspended: true });
  no("demo", { profile: { is_demo: true } });
  no("currency", { profile: { currency: "USD" } }); no("currency", { profile: { currency: null } });
  no("payments_off", {}, { fapshiEnabled: false });
  no("unavailable", { track: { available: false } });
  no("bundled", { track: { release_id: "r1" } });
  no("no_price", { track: { price: 0 } }); no("no_price", { track: { price: null } });
  assert.equal(elig({ track: { available: null } }).ok, true, "available is only 'no' when explicitly false (the store's own rule)");
});
await test("eligibility mirrors the REAL checkout rules (read from the store, the order route and the pay route; none of them changed)", () => {
  const store = read("src/components/music/MusicStorePage.tsx"), orders = read("src/app/api/music/orders/route.ts"), pay = read("src/app/api/music/orders/[id]/pay/route.ts");
  assert.match(store, /const paymentAvailable = currency === "XAF";/);
  assert.match(store, /\.filter\(\(tr: any\) => tr\.available !== false && !tr\.release_id && tr\.price\)/);
  assert.match(orders, /!track \|\| track\.available === false \|\| !track\.price \|\| track\.release_id/);
  assert.match(orders, /\(profile\.currency \|\| "USD"\) !== "XAF"/);
  assert.match(pay, /\["mobile money", "orange money"\]\.includes\(medium\)/);
  assert.match(pay, /!settings\.fapshiEnabled/); assert.match(pay, /is_demo/);
  const checkout = read("src/components/music/MusicSongCheckout.tsx");
  assert.match(checkout, /\[\["mobile money", c\.mtn\], \["orange money", c\.orange\]\]/, "the checkout always lists both providers");
});

// ------------------------------------------------------------------ 2. the song's exact public link
await test("link: the song's EXISTING canonical public page /m/<username>/track/<id> (not a new structure, not the profile, not the store)", () => {
  assert.equal(URLS.songPublicUrl("ayanova", "3f9c1d2e-7b4a-4c6e-9a15-0d8e2b7c4f11", {}), URL_A);
  assert.equal(URLS.songPublicUrl("ayanova", "t2", { NEXT_PUBLIC_SITE_URL: "https://x.test/" }), "https://x.test/m/ayanova/track/t2");
  assert.notEqual(URLS.songPublicUrl("ayanova", "a", {}), URLS.songPublicUrl("ayanova", "b", {}), "a different song is a different link");
  assert.equal(URLS.displayUrl(URL_A), "ringoconnectltd.com/m/ayanova/track/3f9c1d2e-7b4a-4c6e-9a15-0d8e2b7c4f11");
  assert.deepEqual(MODEL.splitUrl("ringoconnectltd.com/m/a/track/ID"), ["ringoconnectltd.com/m/a/track/", "ID"]);
  const route = read("src/app/m/[username]/[type]/[id]/page.tsx");
  assert.match(route, /path: `\/m\/\$\{encodeURIComponent\(params\.username\)\}\/\$\{params\.type\}\/\$\{encodeURIComponent\(params\.id\)\}`/, "the existing page's own canonical path has this shape");
  assert.match(route, /VALID_TYPES = \["track", "release", "merch", "ticket"\]/);
});

// ------------------------------------------------------------------ 3. the WhatsApp number
await test("whatsapp: formatted from the stored digits, never invented; unusable = no contact line", () => {
  const f = PHONE.formatWhatsappDisplay;
  assert.equal(f("237677123456"), "+237 677 12 34 56");
  assert.equal(f("+237 677-12-34-56"), "+237 677 12 34 56");
  assert.equal(f("00237677123456"), "+237 677 12 34 56");
  assert.equal(f("677123456"), "677 12 34 56", "stored without a country code: no '+237' is invented");
  assert.equal(f("33612345678"), "+33 612 34 56 78");
  for (const none of [null, undefined, "", "   ", "abc", "12345", "1".repeat(20), 237677123456]) assert.equal(f(none), null, String(none));
});

// ------------------------------------------------------------------ 4. what the flyer says (EN + FR)
await test("content: song, artist, call to action, WhatsApp, link, the real payment methods and the fixed footer; EN and FR", () => {
  const m = MODEL.promoModel(base);
  assert.deepEqual([m.tag, m.title, m.artist, m.cta], ["NEW MUSIC", "Midnight Drive", "Aya Nova", "BUY THIS SONG ON RINGO CONNECT"]);
  assert.deepEqual([m.contactLabel, m.whatsapp, m.url], ["Contact the Artist", "+237 677 12 34 56", "ringoconnectltd.com/m/ayanova/track/3f9c1d2e-7b4a-4c6e-9a15-0d8e2b7c4f11"]);
  assert.deepEqual(m.payments.map((p) => p.name), ["MTN Mobile Money", "Orange Money"]);
  assert.deepEqual([m.footerTitle, m.footerUrl], ["Powered by Ringo Connect", "www.ringoconnectltd.com"]);
  const fr = MODEL.promoModel({ ...base, locale: "fr", tag: 1 });
  assert.deepEqual([fr.tag, fr.cta, fr.contactLabel], ["DISPONIBLE MAINTENANT", "ACHETER CE TITRE SUR RINGO CONNECT", "Contacter l'artiste"]);
  assert.deepEqual([fr.footerTitle, fr.footerUrl], ["Powered by Ringo Connect", "www.ringoconnectltd.com"], "the footer is never translated");
  assert.deepEqual(T.en.music.promo.tags, ["NEW MUSIC", "OUT NOW", "NEW RELEASE", "NOW AVAILABLE"]);
  assert.deepEqual(T.fr.music.promo.tags, ["NOUVEAUTÉ MUSICALE", "DISPONIBLE MAINTENANT", "NOUVELLE SORTIE", "DÉSORMAIS DISPONIBLE"]);
  assert.deepEqual(Object.keys(T.en.music.promo).sort(), Object.keys(T.fr.music.promo).sort(), "EN and FR have the same keys");
  assert.doesNotMatch(JSON.stringify(T.en.music.promo.tags.concat(T.fr.music.promo.tags)), /ringo/i, "no Ringo Connect branding in the headline");
});
await test("content: missing optional data never breaks it: no WhatsApp = no contact line; no payment method = no payment line; an undrawable title or artist is refused cleanly", () => {
  const m = MODEL.promoModel({ ...base, whatsapp: null, payments: [] });
  assert.equal(m.whatsapp, null); assert.deepEqual(m.payments, []);
  assert.equal(MODEL.promoModel({ ...base, whatsapp: "abc" }).whatsapp, null, "an unusable number is dropped, never shown");
  assert.deepEqual(MODEL.promoModel({ ...base, payments: ["orange"] }).payments.map((p) => p.id), ["orange"], "only the methods passed in are ever shown");
  assert.throws(() => MODEL.promoModel({ ...base, title: "\u{1F3B5}" }), /promo_text_not_drawable/);
  assert.throws(() => MODEL.promoModel({ ...base, artist: "العربية" }), /promo_text_not_drawable/);
  assert.equal(MODEL.promoModel({ ...base, title: "Love \u{1F496} Song" }).title, "Love Song");
  const long = MODEL.promoModel({ ...base, title: "A ".repeat(80), artist: "B ".repeat(60) });
  assert.ok(long.title.endsWith("…") && long.artist.endsWith("…"), "very long texts are shortened at a word, with an ellipsis");
  assert.equal(MODEL.promoModel({ ...base, title: "Étoile" }).letter, "É");
  assert.deepEqual([MODEL.normalizeFormat("x"), MODEL.normalizeTheme("x"), MODEL.normalizeTag("9"), MODEL.normalizeLocale("de")], ["square", "paper", 0, "en"], "unknown options fall back to defaults");
});

// ------------------------------------------------------------------ 5. the PNGs
const rendered = {};
await test("render: exact sizes for all three formats, both themes, EN and FR (square 1080x1080, portrait 1080x1920, landscape 1920x1080)", async () => {
  for (const [format, [w, h]] of Object.entries(SIZES)) for (const theme of ["paper", "indigo"]) for (const locale of ["en", "fr"]) {
    const b = await RENDER.renderPromoPng({ ...base, format, theme, locale, coverDataUrl: await solid("#ff00ff") });
    assert.ok(png(b), `${format}/${theme}/${locale} is a PNG`);
    const meta = await sharp(b).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ["png", w, h], `${format}/${theme}/${locale}`);
    assert.ok(b.length > 40_000 && b.length < 3_000_000, `size ${b.length}`);
    if (theme === "paper" && locale === "en") rendered[format] = b;
  }
  assert.equal(MODEL.FORMAT_SIZES.square.width * MODEL.FORMAT_SIZES.square.height, 1080 * 1080);
});
await test("render: deterministic, and the three formats are different layouts (not a stretched copy)", async () => {
  const again = await RENDER.renderPromoPng({ ...base, format: "square", coverDataUrl: await solid("#ff00ff") });
  assert.equal(md5(again), md5(rendered.square));
  const resized = await sharp(rendered.square).resize(1080, 1920, { fit: "fill" }).png().toBuffer();
  assert.notEqual(md5(resized), md5(rendered.portrait));
  assert.notEqual(md5(rendered.portrait), md5(rendered.landscape));
});
await test("cover: the song's real cover is the hero (a solid test cover fills a large share of the flyer), and without a cover a lettered cover is drawn instead", async () => {
  for (const [format, cover] of [["square", 350], ["portrait", 660], ["landscape", 730]]) {
    const n = await count(rendered[format], isMagenta);
    assert.ok(n > cover * cover * 0.9, `${format}: cover pixels ${n}`);
    const none = await RENDER.renderPromoPng({ ...base, format, coverDataUrl: null });
    assert.equal(await count(none, isMagenta), 0, `${format}: no cover colour without a cover`);
    assert.ok(await count(none, (r, g, b) => b > 150 && r < 90) > cover * cover * 0.3, `${format}: the lettered cover is drawn`);
  }
  const wide = await sharp({ create: { width: 1600, height: 500, channels: 3, background: "#ff00ff" } }).jpeg().toBuffer();
  const hosts = ["proj.supabase.co"], okFetch = async () => ({ ok: true, headers: { get: (n) => ({ "content-type": "image/jpeg" }[n.toLowerCase()] ?? null) }, arrayBuffer: async () => wide.buffer.slice(wide.byteOffset, wide.byteOffset + wide.byteLength) });
  const out = await COVER.fetchCoverDataUrl("https://proj.supabase.co/storage/v1/object/public/uploads/c.jpg", { hosts, fetchImpl: okFetch });
  const meta = await sharp(Buffer.from(out.split(",")[1], "base64")).metadata();
  assert.deepEqual([meta.width, meta.height], [1000, 1000], "any cover shape is centre-cropped to a square");
  for (const bad of ["http://proj.supabase.co/a.jpg", "https://evil.example/a.jpg", "https://169.254.169.254/x", "file:///etc/passwd", "", null]) assert.equal(await COVER.fetchCoverDataUrl(bad, { hosts, fetchImpl: async () => { throw new Error("must not be called"); } }), null, String(bad));
  assert.equal(await COVER.fetchCoverDataUrl("https://proj.supabase.co/a.jpg", { hosts, fetchImpl: async () => { throw new Error("down"); } }), null, "a fetch failure = no cover, not an error");
});

// ------------------------------------------------------------------ 6. the QR code
await test("qr: scanning the DOWNLOADED PNG opens exactly that song's page: all formats, both themes, and after a social-media style JPEG recompression", async () => {
  for (const format of Object.keys(SIZES)) for (const theme of ["paper", "indigo"]) {
    const b = await RENDER.renderPromoPng({ ...base, format, theme, coverDataUrl: await solid("#ff00ff") });
    const hit = await decode(b);
    assert.ok(hit, `${format}/${theme}: a QR code is found`);
    assert.equal(hit.data, URL_A, `${format}/${theme}: it decodes to the song URL`);
    const jpeg = await sharp(b).jpeg({ quality: 70 }).toBuffer();
    assert.equal((await decode(jpeg))?.data, URL_A, `${format}/${theme}: still scans after JPEG q70`);
  }
  const other = "https://ringoconnectltd.com/m/ayanova/track/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  assert.equal((await decode(await RENDER.renderPromoPng({ ...base, url: other }))).data, other, "a different song gives a different code");
  const hit = await decode(rendered.square);
  assert.match(hit.data, /\/m\/ayanova\/track\/3f9c1d2e-/); assert.doesNotMatch(hit.data, /\?add=|\/m\/ayanova$/, "not the store, not the profile");
  assert.ok(hit.location.topRightCorner.x - hit.location.topLeftCorner.x > 120, "the code is large enough to scan");
});
await test("qr: black on white with a >= 4-module quiet zone, generated locally with the qrcode package (no third-party QR service)", async () => {
  const QR = L.load("lib/music/promo/qr.ts");
  for (const px of [200, 230, 300]) {
    const a = await QR.qrAsset(URL_A, px);
    const img = Buffer.from(a.dataUrl.split(",")[1], "base64");
    const meta = await sharp(img).metadata();
    assert.deepEqual([meta.width, meta.height], [a.size, a.size]);
    const scale = a.size / (a.modules + 8);
    assert.equal(Number.isInteger(scale), true, "a whole number of pixels per module");
    assert.ok(await count(img, (r, g, b) => r > 250 && g > 250 && b > 250, { left: 0, top: 0, width: a.size, height: Math.floor(scale * 4) }) === a.size * Math.floor(scale * 4), "4-module white quiet zone");
  }
  const src = read("src/lib/music/promo/qr.ts") + read("src/lib/music/promo/render.tsx") + read("src/app/api/music/promo/[id]/route.ts");
  assert.doesNotMatch(src, /https?:\/\/(api\.qrserver|chart\.googleapis|qrcode-monkey)/i, "no external QR service");
  assert.match(src, /from "qrcode"/);
});

// ------------------------------------------------------------------ 7. layout quality
await test("layout: nothing touches the margins (paper theme), for every format, with long artist / title, no cover, no WhatsApp and no payments; the QR still scans", async () => {
  const LONG = { title: "Ma chérie, reviens à la maison avant la fin de la saison des pluies et des grandes vagues", artist: "Les Frères Essomba & The Douala Orchestra of Cameroon Mbarga Atangana" };
  for (const [format, [w, h]] of Object.entries(SIZES)) for (const variant of [{}, { whatsapp: null, payments: [], coverDataUrl: null }, { locale: "fr", tag: 3 }]) {
    const b = await RENDER.renderPromoPng({ ...base, ...LONG, format, ...variant });
    const tag = `${format}/${JSON.stringify(Object.keys(variant))}`;
    for (const [x, y, rw, rh, where] of [[28, 40, 30, h - 80, "left"], [w - 58, 40, 30, h - 80, "right"], [60, 26, w - 120, 22, "top"], [60, h - 48, w - 120, 22, "bottom"]]) {
      assert.equal(await count(b, (r, g, bl) => !nearPaper(r, g, bl), { left: x, top: y, width: rw, height: rh }), 0, `${tag}: ${where} margin is clear`);
    }
    assert.equal((await decode(b))?.data, URL_A, `${tag}: QR scans`);
  }
});
await test("layout: the payment and WhatsApp rows really appear or disappear (and a supplied official logo replaces the text label)", async () => {
  const img = (o) => RENDER.renderPromoPng({ ...base, format: "portrait", ...o });
  const [both, one, none, noWa] = [await img({}), await img({ payments: ["orange"] }), await img({ payments: [] }), await img({ whatsapp: null })];
  assert.equal(new Set([md5(both), md5(one), md5(none), md5(noWa)]).size, 4, "each combination is a different flyer");
  // a slot's logo is drawn as a tile in its own backdrop colour, replacing the text label; a slot with no backdrop colour still renders (white)
  const logoPng = await sharp({ create: { width: 240, height: 96, channels: 3, background: "#ff00ff" } }).png().toBuffer();
  const slot = (extra) => ({ src: "data:image/png;base64," + logoPng.toString("base64"), width: 240, height: 96, ...extra });
  for (const extra of [{ background: "#FFFFFF" }, {}]) {
    const ld = makeLoader({ "@/lib/music/promo/paymentLogos": { PAYMENT_NAMES: { mtn: "MTN Mobile Money", orange: "Orange Money" }, PAYMENT_LOGOS: { mtn: slot(extra), orange: null } } });
    const withLogo = await ld.load("lib/music/promo/render.tsx").renderPromoPng({ ...base, format: "portrait" });
    assert.ok(await count(withLogo, isMagenta) > 1200, "a supplied logo is drawn");
  }
  assert.equal(await count(both, isMagenta), 0);
});
await test("logos: the supplied OFFICIAL Orange Money logo is embedded exactly (a lossless crop of the supplied file), the supplied MTN icon is embedded exactly and always printed beside the text name MTN Mobile Money (nothing is invented, no official-verification claim), and the logo only appears when Orange Money is offered", async () => {
  const LOGOS = L.load("lib/music/promo/paymentLogos.ts").PAYMENT_LOGOS;
  const t = LOGOS.mtn;
  assert.ok(t && /^data:image\/png;base64,/.test(t.src) && t.withName === true, "the MTN icon carries no lettering, so the name always prints beside it");
  const tb = Buffer.from(t.src.split(",")[1], "base64");
  const tm = await sharp(tb).metadata();
  assert.deepEqual([tm.format, tm.width, tm.height, t.width, t.height, t.background], ["png", 139, 137, 139, 137, "#FFFFFF"]);
  assert.match(read("src/lib/music/promo/paymentLogos.ts"), /NOT claimed to be officially/, "provenance is stated honestly");
  const origT = "C:/Users/USER/Downloads/images.jfif";
  if (fs.existsSync(origT)) {
    const { createHash } = await import("crypto");
    assert.match(read("src/lib/music/promo/paymentLogos.ts"), new RegExp(createHash("sha256").update(fs.readFileSync(origT)).digest("hex")));
    const a = await sharp(origT).removeAlpha().extract({ left: 34, top: 13, width: 139, height: 137 }).raw().toBuffer();
    assert.ok(a.equals(await sharp(tb).removeAlpha().raw().toBuffer()), "every pixel equals the supplied icon");
  }
  const o = LOGOS.orange;
  assert.ok(o && /^data:image\/png;base64,/.test(o.src));
  const bytes = Buffer.from(o.src.split(",")[1], "base64");
  const meta = await sharp(bytes).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height, o.width, o.height], ["png", 399, 146, 399, 146], "declared size = real size; a 399x146 crop of the 447x447 supplied file");
  assert.match(o.background, /^#0[0-3]0[0-3]0[0-3]$/i, "its own near-black backdrop is recorded (the white lettering needs it), not made transparent");
  assert.equal(meta.hasAlpha, false, "no transparency was introduced");
  // pixel-for-pixel against the supplied original when it is available on this machine (a crop changes no pixel)
  const orig = "C:/Users/USER/Downloads/images.png";
  if (fs.existsSync(orig)) {
    const { createHash } = await import("crypto");
    assert.match(read("src/lib/music/promo/paymentLogos.ts"), new RegExp(createHash("sha256").update(fs.readFileSync(orig)).digest("hex")), "the recorded source hash matches the supplied file");
    const a = await sharp(orig).removeAlpha().extract({ left: 24, top: 151, width: 399, height: 146 }).raw().toBuffer();
    const b = await sharp(bytes).removeAlpha().raw().toBuffer();
    assert.ok(a.equals(b), "every pixel equals the supplied logo");
  }
  // it shows exactly when Orange Money is among the offered payments
  const marks = (b) => count(b, (r, g, bl) => r > 235 && g > 100 && g < 150 && bl < 40, { left: 0, top: 1300, width: 1080, height: 420 }); // the logo's orange arrow
  const withOrange = await RENDER.renderPromoPng({ ...base, format: "portrait", theme: "paper" });
  const onlyMtn = await RENDER.renderPromoPng({ ...base, format: "portrait", theme: "paper", payments: ["mtn"] });
  const none = await RENDER.renderPromoPng({ ...base, format: "portrait", theme: "paper", payments: [] });
  assert.ok(await marks(withOrange) > 300, "the Orange Money mark is on the flyer");
  assert.equal(await marks(onlyMtn), 0, "no Orange logo when Orange Money is not offered");
  assert.equal(await marks(none), 0, "no logo when no payment is offered");
  assert.deepEqual(MODEL.promoModel({ ...base, payments: ["mtn"] }).payments.map((p) => p.name), ["MTN Mobile Money"], "MTN keeps its text name next to the icon");
});

// ------------------------------------------------------------------ 8. the API: owner only, promotable songs only, read-only
const UUID_T = "3f9c1d2e-7b4a-4c6e-9a15-0d8e2b7c4f11", UUID_O = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
function routeRun({ user = { id: "u1" }, profileRow = { ...profile, user_id: "u1", categories: ["music_entertainment"], category: "music_entertainment" }, tracks = [{ ...track, id: UUID_T }], settings = { fapshiEnabled: true }, suspended = false, cover = null } = {}) {
  const writes = [];
  const from = (table) => {
    const filters = [];
    const q = {
      select: () => q,
      eq: (c, v) => (filters.push([c, v]), q),
      order: () => q,
      single: async () => ({ data: (table === "profiles" ? [profileRow] : tracks).find((r) => filters.every(([c, v]) => r[c] === v)) ?? null, error: null }),
      maybeSingle: async () => ({ data: (table === "profiles" ? [profileRow] : tracks).find((r) => filters.every(([c, v]) => r[c] === v)) ?? null, error: null }),
      insert: () => (writes.push("insert"), q), update: () => (writes.push("update"), q), delete: () => (writes.push("delete"), q), upsert: () => (writes.push("upsert"), q),
    };
    return q;
  };
  class NextResponse extends Response { static json(body, init = {}) { return new Response(JSON.stringify(body), { status: init.status ?? 200, headers: { "content-type": "application/json", ...(init.headers || {}) } }); } }
  const ld = makeLoader({
    "@/lib/supabase/server": { createClient: () => ({ auth: { getUser: async () => ({ data: { user } }) }, from }) },
    "@/lib/platformSettings": { getPlatformSettings: async () => settings },
    "@/lib/publicProfileVisibility": { isPublicProfileSuspended: async () => suspended },
    "@/lib/music/promo/cover": { fetchCoverDataUrl: async () => cover },
    "next/server": { NextResponse },
  });
  return { GET: ld.load("app/api/music/promo/[id]/route.ts").GET, writes };
}
const call = (r, id, qs = "") => r.GET(new Request(`http://x/api/music/promo/${id}${qs}`), { params: { id } });
await test("api: the owner gets the flyer PNG for their own promotable song, with the exact size, the song's own QR, and a download header only when asked; nothing is stored or written", async () => {
  const r = routeRun({ cover: await solid("#ff00ff") });
  for (const [format, [w, h]] of Object.entries(SIZES)) {
    const res = await call(r, UUID_T, `?format=${format}&theme=indigo&tag=2&lang=fr`);
    assert.equal(res.status, 200); assert.equal(res.headers.get("content-type"), "image/png"); assert.match(res.headers.get("cache-control"), /private/);
    assert.equal(res.headers.get("content-disposition"), null, "preview: no download header");
    const buf = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([(await sharp(buf).metadata()).width, (await sharp(buf).metadata()).height], [w, h]);
    assert.equal((await decode(buf)).data, `https://ringoconnectltd.com/m/ayanova/track/${UUID_T}`, "the QR is this song's page");
    assert.ok(await count(buf, isMagenta) > 100000, "the cover is on it");
  }
  const dl = await call(r, UUID_T, "?format=portrait&download=1");
  assert.match(dl.headers.get("content-disposition"), /^attachment; filename="Aya-Nova-Midnight-Drive-portrait\.png"$/);
  assert.deepEqual(r.writes, [], "read-only: nothing inserted, updated or deleted");
  const src = read("src/app/api/music/promo/[id]/route.ts");
  assert.doesNotMatch(src, /\.(insert|update|delete|upsert|upload)\(|createAdminClient|storage/, "no writes, no storage, no service-role client");
});
await test("api: only the signed-in artist's OWN song; unknown / invalid / someone else's song, signed-out, non-music accounts and non-promotable songs are refused", async () => {
  assert.equal((await call(routeRun(), "not-a-uuid")).status, 404);
  assert.equal((await call(routeRun({ user: null }), UUID_T)).status, 401);
  assert.equal((await call(routeRun({ profileRow: { ...profile, user_id: "u1", categories: ["restaurant"], category: "restaurant" } }), UUID_T)).status, 403);
  assert.equal((await call(routeRun(), UUID_O)).status, 404, "an unknown song");
  assert.equal((await call(routeRun({ tracks: [{ ...track, id: UUID_O, profile_id: "someone-else" }] }), UUID_O)).status, 404, "someone else's song is not even found");
  for (const [name, opts, reason] of [["currency", { profileRow: { ...profile, currency: "USD", user_id: "u1", category: "music_entertainment", categories: ["music_entertainment"] } }, "currency"], ["payments off", { settings: { fapshiEnabled: false } }, "payments_off"], ["suspended", { suspended: true }, "suspended"], ["no price", { tracks: [{ ...track, id: UUID_T, price: 0 }] }, "no_price"], ["bundled", { tracks: [{ ...track, id: UUID_T, release_id: "r" }] }, "bundled"]]) {
    const res = await call(routeRun(opts), UUID_T);
    assert.equal(res.status, 409, name); assert.equal((await res.json()).reason, reason, name);
  }
  const bad = await call(routeRun({ tracks: [{ ...track, id: UUID_T, title: "\u{1F3B5}" }] }), UUID_T);
  assert.equal(bad.status, 422, "an undrawable title is a clean error, not a crash");
});
await test("api: the artist name falls back track.artist_name -> profile name -> username; the query string only picks the look, never the content", async () => {
  const a = await (await call(routeRun({ tracks: [{ ...track, id: UUID_T, artist_name: "Stage Name" }] }), UUID_T, "?format=square&title=HACKED&artist=HACKED&url=https://evil.example&whatsapp=1&payments=x")).arrayBuffer();
  const b = await (await call(routeRun({ tracks: [{ ...track, id: UUID_T, artist_name: "Stage Name" }] }), UUID_T, "?format=square")).arrayBuffer();
  assert.equal(md5(Buffer.from(a)), md5(Buffer.from(b)), "extra parameters change nothing");
  assert.equal((await decode(Buffer.from(a))).data, `https://ringoconnectltd.com/m/ayanova/track/${UUID_T}`);
  const stage = await RENDER.renderPromoPng({ ...base, artist: "Stage Name", title: "Midnight Drive", url: `https://ringoconnectltd.com/m/ayanova/track/${UUID_T}` });
  assert.equal(md5(Buffer.from(a)), md5(stage), "the flyer used the song's artist name");
});

// ------------------------------------------------------------------ 9. the dashboard
const dashLoader = (locale, pathname = "/dashboard/music/promotion") => makeLoader({
  "@/components/LanguageProvider": { useLanguage: () => ({ locale, t: T[locale] }) },
  "lucide-react": new Proxy({}, { get: (_, n) => (p) => React.createElement("svg", { "data-i": String(n) }) }),
  "next/link": { __esModule: true, default: (p) => React.createElement("a", { href: p.href, className: p.className }, p.children) },
  "next/navigation": { usePathname: () => pathname },
  "@/components/dashboard/SectionTabs": { __esModule: true, default: (p) => React.createElement("nav", null, p.tabs.map((x) => React.createElement("a", { key: x.href, href: x.href, "data-active": String(p.isActive(x.href, x.exact)) }, x.label))) },
});
await test("dashboard: the Music dashboard gains a Promotion tab (EN + FR) and every existing tab is unchanged", () => {
  for (const [locale, label] of [["en", "Promotion"], ["fr", "Promotion"]]) {
    const html = renderToStaticMarkup(React.createElement(dashLoader(locale).load("components/music/MusicTabs.tsx").default));
    assert.ok(html.includes(`href="/dashboard/music/promotion"`) && html.includes(`>${label}<`), locale);
    assert.match(html, /data-active="true"[^>]*>Promotion</, "active on its own page");
    for (const href of ["/dashboard/music", "/dashboard/music/orders", "/dashboard/music/sales", "/dashboard/music/customers", "/dashboard/music/earnings"]) assert.ok(html.includes(`href="${href}"`), href);
  }
  const diff = git(`diff -U0 ${BASE} -- src/components/music/MusicTabs.tsx`).split("\n").filter((l) => /^[-+]/.test(l) && !/^(---|\+\+\+)/.test(l));
  assert.deepEqual(diff.filter((l) => l[0] === "-").map((l) => l.slice(1)).filter((l) => !/^import \{ LayoutGrid/.test(l)), [], "only the lucide import line is rewritten; no tab is removed or changed");
});
await test("dashboard: the song list offers 'Create Promotional Flyer' for promotable songs and the plain reason for the others (EN + FR)", () => {
  const songs = [{ id: "a", title: "Midnight Drive", artist: "Aya Nova", cover: null, reason: null }, { id: "b", title: "Sunrise", artist: "Aya Nova", cover: "https://x/c.jpg", reason: "no_price" }];
  const en = renderToStaticMarkup(React.createElement(dashLoader("en").load("components/music/promo/PromoSongList.tsx").default, { songs }));
  assert.ok(en.includes("Create Promotional Flyer") && en.includes('href="/dashboard/music/promotion/a"') && !en.includes('promotion/b"'));
  assert.ok(en.includes("Set a price for this song to promote it."));
  const fr = renderToStaticMarkup(React.createElement(dashLoader("fr").load("components/music/promo/PromoSongList.tsx").default, { songs })).replace(/&#x27;/g, "'");
  assert.ok(fr.includes("Créer une affiche promotionnelle") && fr.includes("Fixez un prix pour ce titre"));
  assert.ok(renderToStaticMarkup(React.createElement(dashLoader("en").load("components/music/promo/PromoSongList.tsx").default, { songs: [] })).includes("You have no songs yet"));
});
await test("dashboard: the studio shows the formats, a live preview of the real PNG, a full-resolution download and what is taken from the profile (EN + FR; missing WhatsApp explained)", () => {
  const props = { trackId: UUID_T, title: "Midnight Drive", artist: "Aya Nova", url: "ringoconnectltd.com/m/ayanova/track/" + UUID_T, whatsapp: "+237 677 12 34 56", payments: ["MTN Mobile Money", "Orange Money"], coverUsable: true };
  const en = renderToStaticMarkup(React.createElement(dashLoader("en").load("components/music/promo/PromoStudio.tsx").default, props));
  for (const s of ["Square", "Portrait", "Landscape", "Download PNG", "NEW MUSIC", "OUT NOW", "NEW RELEASE", "NOW AVAILABLE", "1080 × 1080 px", "+237 677 12 34 56", "MTN Mobile Money · Orange Money"]) assert.ok(en.includes(s), s);
  assert.match(en, new RegExp(`src="/api/music/promo/${UUID_T}\\?format=square&amp;theme=paper&amp;tag=0&amp;lang=en&amp;r=0"`), "the preview is the real PNG");
  assert.match(en, new RegExp(`href="/api/music/promo/${UUID_T}\\?format=square&amp;theme=paper&amp;tag=0&amp;lang=en&amp;download=1"`));
  const fr = renderToStaticMarkup(React.createElement(dashLoader("fr").load("components/music/promo/PromoStudio.tsx").default, { ...props, whatsapp: null, coverUsable: false })).replace(/&#x27;/g, "'");
  for (const s of ["Carré", "Paysage", "Télécharger en PNG", "NOUVEAUTÉ MUSICALE", "Aucun numéro WhatsApp", "pochette"]) assert.ok(fr.includes(s), s);
  assert.match(fr, /lang=fr/, "the flyer language follows the interface language");
});

// ------------------------------------------------------------------ 10. nothing else changed
await test("scope: only the Promo Studio files exist or changed; the music payments, orders, delivery, certificate, shop, checkout, profile, auth, SQL and config are untouched", () => {
  const changed = [...git(`diff --name-only ${BASE}`).split("\n"), ...git("ls-files --others --exclude-standard").split("\n")].map((s) => s.trim()).filter(Boolean);
  const ok = (f) => /^src\/lib\/music\/promo\//.test(f) || /^src\/components\/music\/promo\//.test(f) || /^src\/app\/dashboard\/music\/promotion\//.test(f) || /^src\/app\/api\/music\/promo\//.test(f)
    || /^scripts\/tests\/(musicPromo\.test|musicPromoFiles)\.mjs$/.test(f) || /^scripts\/tests\/[A-Za-z]+\.test\.mjs$/.test(f)
    || ["src/components/music/MusicTabs.tsx", "src/lib/i18n/translations.en.ts", "src/lib/i18n/translations.fr.ts"].includes(f);
  assert.deepEqual(changed.filter((f) => !ok(f)), [], "no file outside the feature");
  const guardTests = changed.filter((f) => /^scripts\/tests\/[A-Za-z]+\.test\.mjs$/.test(f) && f !== "scripts/tests/musicPromo.test.mjs");
  for (const f of guardTests) {
    const added = git(`diff -U0 ${BASE} -- ${f}`).split("\n").filter((l) => /^\+/.test(l) && !/^\+\+\+/.test(l)).join("\n");
    assert.match(added, /MUSIC_PROMO_FILES/, `${f}: only registers the promo files in an existing scope guard`);
  }
  const protectedNow = ["src/lib/musicOrderPayment.ts", "src/lib/fapshi.ts", "src/app/api/music/orders", "src/lib/music/delivery", "src/lib/music/certificate", "src/lib/music/access", "src/components/music/MusicStorePage.tsx", "src/components/music/MusicSongCheckout.tsx", "src/components/music/ItemDetailPage.tsx", "src/components/editor", "src/lib/musicAuth.ts", "src/lib/categories.ts", "src/app/m", "supabase", "package.json", "package-lock.json", "next.config.mjs", "vercel.json", "tsconfig.tsbuildinfo"];
  assert.equal(git(`diff --name-only ${BASE} -- ${protectedNow.join(" ")}`).trim(), "", "no protected file differs from the starting revision");
  const tabs = git(`diff -U0 ${BASE} -- src/lib/i18n/translations.en.ts src/lib/i18n/translations.fr.ts`).split("\n").filter((l) => /^-/.test(l) && !/^---/.test(l));
  assert.deepEqual(tabs, [], "translations: lines are only added");
});
await test("branding: no Ringo Connect logo or name at the top; the footer is the exact two-line text; Ringo is recognisable through the CTA and footer", () => {
  const src = read("src/lib/music/promo/render.tsx");
  assert.doesNotMatch(src, /ringo-logo|\/logo\.png|ringo-symbol|brand\//, "no Ringo logo is drawn anywhere");
  const model = read("src/lib/music/promo/model.ts");
  assert.match(model, /FOOTER_TITLE = "Powered by Ringo Connect"/); assert.match(model, /FOOTER_URL = "www\.ringoconnectltd\.com"/);
  assert.ok(src.indexOf("<Tag c={c} />") < src.indexOf("<Footer"), "the headline tag comes first, the footer last");
  assert.ok(/#4F46E5/.test(src), "the Ringo indigo is the accent");
});
await test("no external service: the feature code calls no AI image service and no QR service; the only network access is the cover download from this project's own Supabase storage; nothing is written", () => {
  const files = ["cover", "eligibility", "model", "paymentLogos", "phone", "qr", "render", "urls"].map((n) => `src/lib/music/promo/${n}.${n === "render" ? "tsx" : "ts"}`).concat(["src/app/api/music/promo/[id]/route.ts", "src/components/music/promo/PromoStudio.tsx", "src/components/music/promo/PromoSongList.tsx", "src/app/dashboard/music/promotion/page.tsx", "src/app/dashboard/music/promotion/[id]/page.tsx"]);
  for (const f of files) {
    const code = read(f).replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(code, /openai|anthropic|replicate|stability|midjourney|dall-?e|huggingface|@anthropic-ai|ai\/sdk/i, `${f}: no AI image/text service`);
    assert.doesNotMatch(code, /qrserver|chart\.googleapis|qrcode-monkey|goqr|qr-code-generator\.com/i, `${f}: no QR service`);
    const urls = [...code.matchAll(/https?:\/\/[^\s"'`)\]]+/g)].map((m) => m[0]);
    assert.deepEqual(urls.filter((u) => !/^https:\/\/ringoconnectltd\.com$/.test(u) && !/^http:\/\/x\//.test(u)), [], `${f}: the only absolute URL literal is the site's own default base`);
    assert.doesNotMatch(code, /\.(insert|update|delete|upsert|upload)\(|createAdminClient|\.rpc\(|writeFile|storage\.from/, `${f}: nothing is written or stored`);
    if (f !== "src/lib/music/promo/cover.ts") assert.doesNotMatch(code, /\bfetch\(/, `${f}: no network call outside the cover download`);
  }
});
await test("footer: exactly 'Powered by Ringo Connect' / 'www.ringoconnectltd.com' with NO http:// or https://, in all 3 formats, both styles and both languages; no protocol is printed anywhere on the flyer", () => {
  for (const format of MODEL.PROMO_FORMATS) for (const theme of MODEL.PROMO_THEMES) for (const locale of ["en", "fr"]) {
    const m = MODEL.promoModel({ ...base, format, theme, locale });
    assert.deepEqual([m.footerTitle, m.footerUrl], ["Powered by Ringo Connect", "www.ringoconnectltd.com"], `${format}/${theme}/${locale}`);
    for (const [key, value] of Object.entries(m)) if (typeof value === "string") assert.doesNotMatch(value, /:\/\//, `${format}/${theme}/${locale}: ${key} prints a protocol`);
    assert.doesNotMatch(JSON.stringify(m.urlLines), /https?:/i, "the printed song link has no protocol either");
  }
  assert.match(read("src/lib/music/promo/model.ts"), /export const FOOTER_URL = "www\.ringoconnectltd\.com";/);
  const draw = read("src/lib/music/promo/render.tsx");
  assert.match(draw, /\{m\.footerTitle\}/); assert.match(draw, /\{m\.footerUrl\}/);
  assert.doesNotMatch(draw.replace(/^\s*\/\/.*$/gm, ""), /["'`]https?:\/\//, "the renderer holds no http(s) string literal");
  for (const loc of ["en", "fr"]) assert.doesNotMatch(JSON.stringify(T[loc].music.promo, (k, v) => (typeof v === "function" ? v("A", "B", "C") : v)), /:\/\/|www\./i, `${loc}: the promo copy holds no URL (the footer is not a translation)`);
});

console.log(`\nmusicPromo: ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log("\nFAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
  process.exit(1);
}
