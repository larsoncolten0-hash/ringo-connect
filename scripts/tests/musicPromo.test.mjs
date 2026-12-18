// Ringo Music Promo Studio: the promotional artwork an artist generates for one of their published songs, in four reference-based categories (Out Now, Now Available, New Music, Now Playing).
// Proves: each category is its own layout in all three formats; external platform logos appear only where the category allows and only when ticked; Now Available shows only Ringo Connect and the
// MTN / Orange Money logos; twelve colour themes recolour without changing the composition and keep readable contrast; the song link is never printed and the QR code in the downloaded PNG opens
// that exact song's page; pre-save wording cannot appear while the feature does not exist; the flyer says exactly what the song and profile say; EN + FR; the API validates every choice, only serves
// the owner's own promotable songs and writes nothing; the dashboard renders; and nothing outside this feature (payments, orders, delivery, certificates, shop, checkout, SQL) changed.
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
const BASE = (() => { try { git("cat-file -e 514345d"); return "514345d"; } catch { return "HEAD"; } })(); // the revision the artwork redesign started from

let passed = 0;
const failures = [];
const test = async (name, fn) => { try { await fn(); passed++; } catch (e) { failures.push(`${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 6).join("\n    ")}`); } };
const md5 = (b) => createHash("md5").update(b).digest("hex");
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const png = (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

const L = makeLoader();
const ELIG = L.load("lib/music/promo/eligibility.ts");
const URLS = L.load("lib/music/promo/urls.ts");
const PHONE = L.load("lib/music/promo/phone.ts");
const MODEL = L.load("lib/music/promo/model.ts");
const THEMES = L.load("lib/music/promo/themes.ts");
const PLATFORMS = L.load("lib/music/promo/platformLogos.ts");
const RENDER = L.load("lib/music/promo/render.tsx");
const COVER = L.load("lib/music/promo/cover.ts");
const T = L.load("lib/i18n/translations.ts").translations;

const SIZES = { square: [1080, 1080], portrait: [1080, 1920], landscape: [1920, 1080] };
const CATEGORIES = ["out_now", "now_available", "new_music", "now_playing"];
const FORMATS = Object.keys(SIZES);
const URL_A = "https://ringoconnectltd.com/m/ayanova/track/3f9c1d2e-7b4a-4c6e-9a15-0d8e2b7c4f11";
const base = { locale: "en", format: "square", category: "out_now", theme: "champagne_gold", platforms: [], title: "Midnight Drive", artist: "Aya Nova", coverDataUrl: null, whatsapp: "237677123456", url: URL_A, payments: ["mtn", "orange"] };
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
const isSpotifyGreen = (r, g, b) => Math.abs(r - 46) < 30 && Math.abs(g - 190) < 30 && Math.abs(b - 89) < 30;
const isYoutubeRed = (r, g, b) => Math.abs(r - 221) < 25 && Math.abs(g - 44) < 25 && Math.abs(b - 40) < 25;
const isOrangeMark = (r, g, b) => r > 235 && g > 100 && g < 150 && b < 40;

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
  // The pay route is a thin wrapper now: its rules (providers, the on/off switch, demo refusal) live in src/lib/music/pay/start.ts.
  const store = read("src/components/music/MusicStorePage.tsx"), orders = read("src/app/api/music/orders/route.ts"), pay = read("src/lib/music/pay/start.ts");
  assert.match(store, /const paymentAvailable = currency === "XAF";/);
  assert.match(store, /\.filter\(\(tr: any\) => tr\.available !== false && !tr\.release_id && tr\.price\)/);
  assert.match(orders, /!track \|\| track\.available === false \|\| !track\.price \|\| track\.release_id/);
  assert.match(orders, /\(profile\.currency \|\| "USD"\) !== "XAF"/);
  assert.match(pay, /MEDIA = \["mobile money", "orange money"\]/); assert.match(pay, /MEDIA\.includes\(medium\)/);
  assert.match(pay, /!\(await deps\.fapshiEnabled\(\)\)/); assert.match(pay, /is_demo/);
  const checkout = read("src/components/music/MusicSongCheckout.tsx");
  assert.match(checkout, /\[\["mobile money", c\.mtn\], \["orange money", c\.orange\]\]/, "the checkout always lists both providers");
});
// ------------------------------------------------------------------ 2. the song's exact public link
await test("link: the song's EXISTING canonical public page /m/<username>/track/<id> (not a new structure, not the profile, not the store)", () => {
  assert.equal(URLS.songPublicUrl("ayanova", "3f9c1d2e-7b4a-4c6e-9a15-0d8e2b7c4f11", {}), URL_A);
  assert.equal(URLS.songPublicUrl("ayanova", "t2", { NEXT_PUBLIC_SITE_URL: "https://x.test/" }), "https://x.test/m/ayanova/track/t2");
  assert.notEqual(URLS.songPublicUrl("ayanova", "a", {}), URLS.songPublicUrl("ayanova", "b", {}), "a different song is a different link");
  const route = read("src/app/m/[username]/[type]/[id]/page.tsx");
  assert.match(route, /path: `\/m\/\$\{encodeURIComponent\(params\.username\)\}\/\$\{params\.type\}\/\$\{encodeURIComponent\(params\.id\)\}`/, "the existing page's own canonical path has this shape");
  assert.match(route, /VALID_TYPES = \["track", "release", "merch", "ticket"\]/);
});
await test("whatsapp: formatted from the stored digits, never invented; unusable = no contact line", () => {
  const f = PHONE.formatWhatsappDisplay;
  assert.equal(f("237677123456"), "+237 677 12 34 56");
  assert.equal(f("+237 677-12-34-56"), "+237 677 12 34 56");
  assert.equal(f("00237677123456"), "+237 677 12 34 56");
  assert.equal(f("677123456"), "677 12 34 56", "stored without a country code: no '+237' is invented");
  assert.equal(f("33612345678"), "+33 612 34 56 78");
  for (const none of [null, undefined, "", "   ", "abc", "12345", "1".repeat(20), 237677123456]) assert.equal(f(none), null, String(none));
});

// ------------------------------------------------------------------ 4. what the flyer says (EN + FR), per category
await test("content: the four categories say what the references say, adapted to Ringo Connect (EN)", () => {
  const m = (category, extra = {}) => MODEL.promoModel({ ...base, category, ...extra });
  const on = m("out_now"), na = m("now_available"), nm = m("new_music"), np = m("now_playing");
  assert.deepEqual([on.headline, on.barLabel, on.scanLabel], ["OUT NOW!!!", "Available Now", "Scan to listen"]);
  assert.deepEqual([na.headline, na.subline, na.scanLabel], ["NOW AVAILABLE", "BUY NOW ON RINGO CONNECT", "Scan to buy"]);
  assert.notEqual(na.subline, "All Streaming Platforms");
  assert.deepEqual([nm.headline, nm.on, nm.banner], ["NEW MUSIC ALERT", "On", "NEW ON RINGO CONNECT"]);
  assert.deepEqual([np.headline, np.subline], ["NOW PLAYING", "ON RINGO CONNECT"]);
  assert.deepEqual([m("out_now").title, m("out_now").artist], ["Midnight Drive", "Aya Nova"]);
  assert.deepEqual([on.contactLabel, on.whatsapp], ["Contact the Artist", "+237 677 12 34 56"]);
  assert.deepEqual(na.payments.map((p) => p.name), ["MTN Mobile Money", "Orange Money"]);
  assert.deepEqual([on.footerTitle, on.footerUrl], ["Powered by Ringo Connect", "www.ringoconnectltd.com"]);
  assert.equal(MODEL.promoModel({ ...base, category: "nonsense" }).category, "out_now", "an unknown category falls back safely");
});
await test("content: FR copy exists for every category; the footer is never translated; EN and FR have the same keys; 'NEW RELEASE' is gone everywhere", () => {
  const fr = (category) => MODEL.promoModel({ ...base, locale: "fr", category });
  assert.deepEqual([fr("out_now").headline, fr("now_available").headline, fr("new_music").headline, fr("now_playing").headline], ["DISPONIBLE !!!", "DÉSORMAIS DISPONIBLE", "NOUVEAUTÉ MUSICALE", "EN ÉCOUTE"]);
  assert.equal(fr("now_available").subline, "ACHETEZ MAINTENANT SUR RINGO CONNECT");
  assert.deepEqual([fr("out_now").footerTitle, fr("out_now").footerUrl], ["Powered by Ringo Connect", "www.ringoconnectltd.com"]);
  const keys = (o) => Object.keys(o).sort();
  assert.deepEqual(keys(T.en.music.promo), keys(T.fr.music.promo), "EN and FR have the same keys");
  for (const c of CATEGORIES) assert.deepEqual(keys(T.en.music.promo.categories[c]), keys(T.fr.music.promo.categories[c]), `categories.${c}`);
  assert.deepEqual(keys(T.en.music.promo.themes), keys(T.fr.music.promo.themes));
  assert.equal(T.en.music.promo.tags, undefined, "the old four 'tags' (which held NEW RELEASE) no longer exist");
  assert.doesNotMatch(JSON.stringify(T.en.music.promo) + JSON.stringify(T.fr.music.promo), /NEW RELEASE|NOUVELLE SORTIE/i);
  assert.doesNotMatch(JSON.stringify(MODEL.promoModel(base)) + read("src/lib/music/promo/render.tsx"), /NEW RELEASE/i);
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
  assert.deepEqual([MODEL.normalizeFormat("x"), MODEL.normalizeCategory("x"), MODEL.normalizeTheme("x"), MODEL.normalizeLocale("de")], ["square", "out_now", "warm_cream", "en"], "unknown options fall back to defaults");
});

// ------------------------------------------------------------------ 4b. the song link is never printed
await test("no visible song URL: nothing the flyer prints contains the link, a protocol or a path; the QR code is the only way in", () => {
  for (const category of CATEGORIES) for (const locale of ["en", "fr"]) {
    const m = MODEL.promoModel({ ...base, category, locale, platforms: ["spotify", "youtube"] });
    const printed = JSON.stringify(m);
    assert.doesNotMatch(printed, /\/m\/ayanova|track\/|https?:|ringoconnectltd\.com\/m/i, `${category}/${locale}`);
    for (const k of ["url", "urlLines", "orOpen"]) assert.equal(k in m, false, `model has no '${k}'`);
  }
  const draw = read("src/lib/music/promo/render.tsx").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(draw, /\{input\.url\}|\bm\.url\b|urlLines|displayUrl|splitUrl/, "the renderer never reads the link as text; it only gives it to the QR generator");
  assert.match(draw, /qrAsset\(input\.url,/);
  assert.equal("splitUrl" in MODEL, false);
});

// ------------------------------------------------------------------ 5. platforms: where they may appear
await test("platforms: Out Now and Now Playing take the ticked platforms (ordered, deduplicated); Now Available and New Music never show any, however they are asked", () => {
  const n = MODEL.normalizePlatforms;
  assert.deepEqual(n("out_now", ["deezer", "spotify", "spotify"]), ["spotify", "deezer"], "display order, once each");
  assert.deepEqual(n("now_playing", "youtube, audiomack"), ["audiomack", "youtube"], "a comma list works too");
  assert.deepEqual(n("out_now", []), []); assert.deepEqual(n("out_now", undefined), []); assert.deepEqual(n("out_now", null), []);
  for (const c of ["now_available", "new_music"]) assert.deepEqual(n(c, ["spotify", "youtube", "deezer", "audiomack"]), [], c);
  assert.deepEqual(n("out_now", ["apple_music", "apple", "itunes", "tidal", "boomplay", "../etc", "<b>", "SPOTIFY"]), ["spotify"], "unknown platforms (including Apple Music, which has no logo yet) are dropped; matching ignores case");
  assert.deepEqual(MODEL.PROMO_PLATFORMS, ["spotify", "audiomack", "youtube", "deezer"]);
  assert.deepEqual(MODEL.PLATFORM_CATEGORIES, ["out_now", "now_playing"]);
  for (const c of CATEGORIES) assert.equal(MODEL.categoryAllowsPlatforms(c), c === "out_now" || c === "now_playing", c);
  for (const c of ["now_available", "new_music"]) assert.deepEqual(MODEL.promoModel({ ...base, category: c, platforms: ["spotify"] }).platforms, [], `${c}: the model itself drops them`);
  assert.deepEqual(MODEL.promoModel({ ...base, category: "now_playing", platforms: ["spotify", "deezer"] }).platforms.map((p) => p.name), ["Spotify", "Deezer"]);
});
await test("platforms: the official logos are embedded as supplied (four platforms plus the Ringo Connect lockup), Apple Music is NOT among them, and Spotify / YouTube print their name beside the icon", async () => {
  assert.deepEqual(Object.keys(PLATFORMS.PLATFORM_LOGOS).sort(), ["audiomack", "deezer", "spotify", "youtube"]);
  const names = L.load("lib/music/promo/platforms.ts");
  assert.deepEqual([names.PLATFORM_NAMED.spotify, names.PLATFORM_NAMED.youtube, names.PLATFORM_NAMED.audiomack, names.PLATFORM_NAMED.deezer], [true, true, false, false], "icon-only files carry their name; the wordmark files do not");
  assert.deepEqual(names.PLATFORM_NAMES, { spotify: "Spotify", audiomack: "Audiomack", youtube: "YouTube", deezer: "Deezer" });
  const src = read("src/lib/music/promo/platformLogos.ts");
  assert.doesNotMatch(src.replace(/^\s*\/\/.*$/gm, ""), /apple|itunes/i, "no Apple Music / iTunes artwork in code");
  for (const [id, logo] of [...Object.entries(PLATFORMS.PLATFORM_LOGOS), ["ringo", PLATFORMS.RINGO_LOGO]]) {
    assert.match(logo.src, /^data:image\/png;base64,/, id);
    const meta = await sharp(Buffer.from(logo.src.split(",")[1], "base64")).metadata();
    assert.deepEqual([meta.width, meta.height], [logo.width, logo.height], `${id}: declared size = real size (never stretched)`);
    assert.ok(Math.max(logo.width, logo.height) >= 120, `${id}: large enough to stay sharp`);
  }
  // the original files, when present on this machine: every logo is the supplied file (hash recorded) and keeps its proportions
  const dir = "D:/Promotional Artwork/Reference/Logos/";
  for (const [id, file] of [["spotify", "Spotify.png"], ["audiomack", "audiomack-logo.png"], ["youtube", "Youtube Logo.png"], ["deezer", "Deezer.png"]]) {
    if (!fs.existsSync(dir + file)) continue;
    assert.match(src, new RegExp(sha256(fs.readFileSync(dir + file))), `${id}: the recorded source hash matches the supplied file`);
  }
  const ratio = (l) => l.width / l.height;
  assert.ok(Math.abs(ratio(PLATFORMS.PLATFORM_LOGOS.deezer) - 624 / 120) < 0.05 && Math.abs(ratio(PLATFORMS.PLATFORM_LOGOS.audiomack) - 1000 / 570) < 0.05, "wordmarks keep their cropped proportions");
  assert.equal(PLATFORMS.PLATFORM_LOGOS.spotify.width, PLATFORMS.PLATFORM_LOGOS.spotify.height, "Spotify stays a circle");
});

// ------------------------------------------------------------------ 6. themes
await test("themes: twelve professional themes, every category can use any of them, readable contrast on every one, the old two styles still resolve", () => {
  assert.deepEqual(THEMES.PROMO_THEMES, ["ringo_indigo", "midnight_black", "royal_purple", "electric_blue", "emerald_green", "sunset_orange", "burgundy", "rose_pink", "champagne_gold", "silver", "warm_cream", "monochrome"]);
  assert.equal(new Set(THEMES.PROMO_THEMES.map((t) => THEMES.THEME_LOOKS[t].bg)).size, 12, "twelve distinct backgrounds");
  for (const t of THEMES.PROMO_THEMES) {
    const k = THEMES.THEME_LOOKS[t];
    assert.ok(THEMES.contrast(k.ink, k.bg) >= 7, `${t}: headline on background ${THEMES.contrast(k.ink, k.bg).toFixed(2)}`);
    assert.ok(THEMES.contrast(k.sub, k.bg) >= 4.5, `${t}: secondary text on background ${THEMES.contrast(k.sub, k.bg).toFixed(2)}`);
    assert.ok(THEMES.contrast(k.plateInk, k.plate) >= 7, `${t}: text on the bar / banner ${THEMES.contrast(k.plateInk, k.plate).toFixed(2)}`);
    assert.ok(THEMES.contrast("#FFFFFF", k.stageTo) >= 7 && THEMES.contrast("#FFF6DA", k.stageFrom) >= 4.5, `${t}: the Now Playing stage keeps its light headline readable`);
    assert.equal(MODEL.normalizeTheme(t), t);
    assert.deepEqual(Object.keys(T.en.music.promo.themes).includes(t), true, `${t}: named in EN`); assert.equal(typeof T.fr.music.promo.themes[t], "string", `${t}: named in FR`);
  }
  assert.deepEqual([MODEL.normalizeTheme("paper"), MODEL.normalizeTheme("indigo"), MODEL.normalizeTheme("<script>"), MODEL.normalizeTheme(undefined, "rose_pink")], ["warm_cream", "ringo_indigo", "warm_cream", "rose_pink"], "links made with the old styles keep working; junk falls back");
  for (const c of CATEGORIES) assert.ok(THEMES.PROMO_THEMES.includes(MODEL.CATEGORY_DEFAULT_THEME[c]), `${c} opens with one of the twelve`);
  assert.deepEqual(MODEL.CATEGORY_DEFAULT_THEME, { out_now: "champagne_gold", now_available: "warm_cream", new_music: "rose_pink", now_playing: "midnight_black" });
});

// ------------------------------------------------------------------ 7. pre-save: ready, never faked
await test("pre-save: the New Music banner is ready for a real pre-save but says it ONLY if the feature exists AND the song is genuinely upcoming; today nothing can make it appear", () => {
  assert.equal(MODEL.PRESAVE_SUPPORTED, false, "there is no pre-save feature");
  for (const presave of [true, false, undefined]) for (const category of CATEGORIES) for (const locale of ["en", "fr"]) {
    const m = MODEL.promoModel({ ...base, category, locale, presave });
    assert.doesNotMatch(JSON.stringify(m), /pre-?save|pré-?enregistr/i, `${category}/${locale}/presave=${presave}`);
  }
  assert.equal(T.en.music.promo.categories.new_music.presaveBanner, "PRE-SAVE ON RINGO CONNECT");
  assert.equal(T.fr.music.promo.categories.new_music.presaveBanner, "PRÉ-ENREGISTREZ SUR RINGO CONNECT");
  const model = read("src/lib/music/promo/model.ts");
  assert.match(model, /PRESAVE_SUPPORTED && p\.presave === true \? nm\.presaveBanner : nm\.banner/, "both conditions are required");
  const route = read("src/app/api/music/promo/[id]/route.ts");
  assert.doesNotMatch(route, /presave/i, "the API never passes it on: a query string cannot switch it on");
  assert.doesNotMatch(read("src/components/music/promo/PromoStudio.tsx"), /presave/i, "the studio offers no pre-save option");
  assert.ok(fs.existsSync(path.join(REPO, "docs/music-presave-requirements.md")), "the pre-save requirements are documented");
  assert.match(read("docs/music-presave-requirements.md"), /Status: not built/);
});

// ------------------------------------------------------------------ 8. the PNGs
// expected cover edge in pixels per category and format (the artwork is drawn at a per-category scale)
const COVER_PX = { out_now: { square: 378, portrait: 616, landscape: 462 }, now_available: { square: 378, portrait: 588, landscape: 441 }, new_music: { square: 378, portrait: 616, landscape: 462 }, now_playing: { square: 0, portrait: 0, landscape: 0 } };
const rendered = {};
await test("render: every category in every format has the exact size (square 1080x1080, portrait 1080x1920, landscape 1920x1080), with the song's cover and the QR code", async () => {
  const cover = await solid("#ff00ff");
  for (const category of CATEGORIES) for (const [format, [w, h]] of Object.entries(SIZES)) {
    const b = await RENDER.renderPromoPng({ ...base, category, format, theme: MODEL.CATEGORY_DEFAULT_THEME[category], platforms: ["spotify", "youtube"], coverDataUrl: cover });
    assert.ok(png(b), `${category}/${format} is a PNG`);
    const meta = await sharp(b).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ["png", w, h], `${category}/${format}`);
    assert.ok(b.length > 40_000 && b.length < 3_000_000, `${category}/${format}: size ${b.length}`);
    (rendered[category] ||= {})[format] = b;
  }
  assert.equal(MODEL.FORMAT_SIZES.square.width * MODEL.FORMAT_SIZES.square.height, 1080 * 1080);
});
await test("render: the four categories are four different layouts in each format (not one template with other words), and deterministic", async () => {
  for (const format of FORMATS) assert.equal(new Set(CATEGORIES.map((c) => md5(rendered[c][format]))).size, 4, format);
  // compare the layouts' structure with the colours removed: a recoloured copy of one design is not another design
  const edges = async (b) => (await sharp(b).resize(48, 48, { fit: "fill" }).greyscale().normalise().raw().toBuffer());
  const sq = await Promise.all(CATEGORIES.map((c) => edges(rendered[c].square)));
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
    let d = 0; for (let k = 0; k < sq[i].length; k++) d += Math.abs(sq[i][k] - sq[j][k]);
    assert.ok(d / sq[i].length > 12, `${CATEGORIES[i]} vs ${CATEGORIES[j]} differ structurally (${(d / sq[i].length).toFixed(1)})`);
  }
  const again = await RENDER.renderPromoPng({ ...base, category: "out_now", format: "square", theme: "champagne_gold", platforms: ["spotify", "youtube"], coverDataUrl: await solid("#ff00ff") });
  assert.equal(md5(again), md5(rendered.out_now.square));
  const resized = await sharp(rendered.out_now.square).resize(1080, 1920, { fit: "fill" }).png().toBuffer();
  assert.notEqual(md5(resized), md5(rendered.out_now.portrait), "portrait is its own layout, not a stretched square");
});
await test("cover: the song's real cover is the hero in every layout (a solid test cover fills a large share), and without a cover a lettered cover is drawn instead", async () => {
  for (const category of CATEGORIES) for (const format of FORMATS) {
    const n = await count(rendered[category][format], isMagenta);
    const px = COVER_PX[category][format];
    if (px) assert.ok(n > px * px * 0.5, `${category}/${format}: cover pixels ${n}`); else assert.ok(n > 1500, `${category}/${format}: the cover shows on the player`);
    const none = await RENDER.renderPromoPng({ ...base, category, format, theme: MODEL.CATEGORY_DEFAULT_THEME[category], platforms: ["spotify", "youtube"], coverDataUrl: null });
    assert.equal(await count(none, isMagenta), 0, `${category}/${format}: no cover colour without a cover`);
    assert.notEqual(md5(none), md5(rendered[category][format]));
  }
  const wide = await sharp({ create: { width: 1600, height: 500, channels: 3, background: "#ff00ff" } }).jpeg().toBuffer();
  const hosts = ["proj.supabase.co"], okFetch = async () => ({ ok: true, headers: { get: (n) => ({ "content-type": "image/jpeg" }[n.toLowerCase()] ?? null) }, arrayBuffer: async () => wide.buffer.slice(wide.byteOffset, wide.byteOffset + wide.byteLength) });
  const out = await COVER.fetchCoverDataUrl("https://proj.supabase.co/storage/v1/object/public/uploads/c.jpg", { hosts, fetchImpl: okFetch });
  const meta = await sharp(Buffer.from(out.split(",")[1], "base64")).metadata();
  assert.deepEqual([meta.width, meta.height], [1000, 1000], "any cover shape is centre-cropped to a square");
  for (const bad of ["http://proj.supabase.co/a.jpg", "https://evil.example/a.jpg", "https://169.254.169.254/x", "file:///etc/passwd", "", null]) assert.equal(await COVER.fetchCoverDataUrl(bad, { hosts, fetchImpl: async () => { throw new Error("must not fetch"); } }), null, String(bad));
  assert.equal(await COVER.fetchCoverDataUrl("https://proj.supabase.co/a.jpg", { hosts, fetchImpl: async () => { throw new Error("down"); } }), null, "a fetch failure = no cover, not an error");
});

// ------------------------------------------------------------------ 9. the QR code
await test("qr: scanning the DOWNLOADED PNG opens exactly that song's page: all four categories, all three formats, and after a social-media style JPEG recompression", async () => {
  for (const category of CATEGORIES) for (const format of FORMATS) {
    const b = rendered[category][format];
    const hit = await decode(b);
    assert.ok(hit, `${category}/${format}: a QR code is found`);
    assert.equal(hit.data, URL_A, `${category}/${format}: it decodes to the song URL`);
    assert.ok(hit.location.topRightCorner.x - hit.location.topLeftCorner.x > 120, `${category}/${format}: the code is large enough to scan`);
    const jpeg = await sharp(b).jpeg({ quality: 70 }).toBuffer();
    assert.equal((await decode(jpeg))?.data, URL_A, `${category}/${format}: still scans after JPEG q70`);
  }
  const other = "https://ringoconnectltd.com/m/ayanova/track/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  assert.equal((await decode(await RENDER.renderPromoPng({ ...base, category: "new_music", url: other }))).data, other, "a different song gives a different code");
  assert.match(URL_A, /\/m\/ayanova\/track\/3f9c1d2e-/); assert.doesNotMatch((await decode(rendered.out_now.square)).data, /\?add=|\/m\/ayanova$/, "not the store, not the profile");
});
await test("qr: black on white with a >= 4-module quiet zone, generated locally with the qrcode package (no third-party QR service)", async () => {
  const QR = L.load("lib/music/promo/qr.ts");
  for (const px of [210, 250, 290]) {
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
  assert.equal(read("src/lib/music/promo/qr.ts"), (() => { try { return git(`show ${BASE}:src/lib/music/promo/qr.ts`).replace(/\r\n/g, "\n"); } catch { return read("src/lib/music/promo/qr.ts"); } })(), "the QR generator itself is unchanged");
});

// ------------------------------------------------------------------ 10. platform restrictions in the drawn artwork
await test("restrictions (drawn): ticked platforms appear on Out Now and Now Playing only; Now Available and New Music are identical whatever platforms are requested and never show a platform logo", async () => {
  const all = ["spotify", "audiomack", "youtube", "deezer"];
  const img = (o) => RENDER.renderPromoPng({ ...base, format: "square", coverDataUrl: null, ...o });
  for (const category of ["out_now", "now_playing"]) {
    const theme = MODEL.CATEGORY_DEFAULT_THEME[category];
    const none = await img({ category, theme, platforms: [] }), sp = await img({ category, theme, platforms: ["spotify"] }), yt = await img({ category, theme, platforms: ["youtube"] }), every = await img({ category, theme, platforms: all });
    assert.equal(new Set([md5(none), md5(sp), md5(yt), md5(every)]).size, 4, `${category}: each selection is a different flyer`);
    assert.equal(await count(none, isSpotifyGreen), 0, `${category}: no Spotify mark unless ticked`); assert.equal(await count(none, isYoutubeRed), 0, `${category}: no YouTube mark unless ticked`);
    assert.ok(await count(sp, isSpotifyGreen) > 400, `${category}: Spotify appears when ticked`); assert.equal(await count(sp, isYoutubeRed), 0, `${category}: only the ticked platform`);
    assert.ok(await count(yt, isYoutubeRed) > 400, `${category}: YouTube appears when ticked`); assert.equal(await count(yt, isSpotifyGreen), 0);
    assert.ok(await count(every, isSpotifyGreen) > 400 && await count(every, isYoutubeRed) > 400, `${category}: all ticked appear`);
    assert.equal((await decode(every))?.data, URL_A, `${category}: the QR survives a full platform row`);
  }
  for (const category of ["now_available", "new_music"]) {
    const theme = MODEL.CATEGORY_DEFAULT_THEME[category];
    const without = await img({ category, theme, platforms: [] }), requested = await img({ category, theme, platforms: all });
    assert.equal(md5(without), md5(requested), `${category}: requesting platforms changes nothing`);
    assert.equal(await count(requested, isSpotifyGreen), 0, `${category}: no Spotify`); assert.equal(await count(requested, isYoutubeRed), 0, `${category}: no YouTube`);
  }
});
await test("restrictions (drawn): Now Available shows ONLY Ringo Connect and the MTN / Orange Money logos (and only the methods the checkout offers); the other categories draw no payment logos", async () => {
  const img = (o) => RENDER.renderPromoPng({ ...base, format: "portrait", category: "now_available", theme: "warm_cream", platforms: ["spotify", "youtube", "deezer", "audiomack"], coverDataUrl: null, ...o });
  const both = await img({}), onlyMtn = await img({ payments: ["mtn"] }), onlyOrange = await img({ payments: ["orange"] }), none = await img({ payments: [] });
  assert.equal(new Set([md5(both), md5(onlyMtn), md5(onlyOrange), md5(none)]).size, 4, "each payment combination is a different flyer");
  assert.ok(await count(both, isOrangeMark) > 300, "the Orange Money mark is on the flyer");
  assert.ok(await count(onlyOrange, isOrangeMark) > 300); assert.equal(await count(onlyMtn, isOrangeMark), 0, "no Orange logo when it is not offered"); assert.equal(await count(none, isOrangeMark), 0);
  assert.equal(await count(both, isSpotifyGreen), 0); assert.equal(await count(both, isYoutubeRed), 0);
  for (const category of ["out_now", "new_music", "now_playing"]) {
    const a = await RENDER.renderPromoPng({ ...base, format: "square", category, theme: MODEL.CATEGORY_DEFAULT_THEME[category], payments: ["mtn", "orange"] });
    const b = await RENDER.renderPromoPng({ ...base, format: "square", category, theme: MODEL.CATEGORY_DEFAULT_THEME[category], payments: [] });
    assert.equal(md5(a), md5(b), `${category}: payment logos are not part of this layout`);
  }
  const LOGOS = L.load("lib/music/promo/paymentLogos.ts").PAYMENT_LOGOS;
  assert.deepEqual([LOGOS.mtn.width, LOGOS.mtn.height, LOGOS.mtn.withName, LOGOS.orange.width, LOGOS.orange.height], [139, 137, true, 399, 146], "the existing MTN icon and Orange Money logo are the ones in use");
  assert.equal(read("src/lib/music/promo/paymentLogos.ts"), (() => { try { return git(`show ${BASE}:src/lib/music/promo/paymentLogos.ts`).replace(/\r\n/g, "\n"); } catch { return read("src/lib/music/promo/paymentLogos.ts"); } })(), "paymentLogos.ts is untouched (the Ghana-variant MTN file was NOT used)");
});
await test("themes (drawn): every theme renders in every category; recolouring never changes the composition (same cover, same QR, same structure)", async () => {
  const cover = await solid("#ff00ff");
  for (const [i, theme] of THEMES.PROMO_THEMES.entries()) {
    const category = CATEGORIES[i % 4];
    const b = await RENDER.renderPromoPng({ ...base, category, theme, platforms: ["spotify"], coverDataUrl: cover });
    assert.deepEqual([(await sharp(b).metadata()).width, (await sharp(b).metadata()).height], [1080, 1080], `${category}/${theme}`);
    assert.equal((await decode(b))?.data, URL_A, `${category}/${theme}: QR scans`);
    const { data } = await sharp(b).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    if (category !== "now_playing") { const hex = THEMES.THEME_LOOKS[theme].bg; const px = (x, y) => [...data.subarray((y * 1080 + x) * 3, (y * 1080 + x) * 3 + 3)]; const want = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)); assert.ok(px(8, 540).every((v, k) => Math.abs(v - want[k]) < 40), `${category}/${theme}: the page uses the theme's background`); }
  }
  // the same category in two very different themes: identical cover area, different colours
  for (const category of ["out_now", "now_available", "new_music"]) {
    const [a, b] = await Promise.all(["warm_cream", "midnight_black"].map((theme) => RENDER.renderPromoPng({ ...base, category, theme, coverDataUrl: cover })));
    const [na, nb] = [await count(a, isMagenta), await count(b, isMagenta)];
    assert.ok(Math.abs(na - nb) < na * 0.01, `${category}: the cover is drawn identically in both themes (${na} vs ${nb})`);
    assert.notEqual(md5(a), md5(b));
  }
});

// ------------------------------------------------------------------ 11. layout quality
const bandsClear = async (buf, w, h, band = 20) => {
  const { data } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = (x, y) => (y * w + x) * 3;
  const near = (a, b) => Math.abs(data[a] - data[b]) < 36 && Math.abs(data[a + 1] - data[b + 1]) < 36 && Math.abs(data[a + 2] - data[b + 2]) < 36;
  // the outermost 4px are ignored (image-edge anti-aliasing); the rest of each band must match its own row's / column's reference pixel, i.e. be plain background
  for (let y = 4; y < h - 4; y++) {
    for (let x = 5; x < band; x++) if (!near(px(x, y), px(4, y))) return `left band, row ${y}`;
    for (let x = w - band; x < w - 5; x++) if (!near(px(x, y), px(w - 5, y))) return `right band, row ${y}`;
  }
  for (let y = 4; y < band; y++) for (let x = 5; x < w - 4; x += 2) if (!near(px(x, y), px(4, y))) return `top band, x ${x}`;
  for (let y = h - band; y < h - 4; y++) for (let x = 5; x < w - 4; x += 2) if (!near(px(x, y), px(4, y))) return `bottom band, x ${x}`;
  return null;
};
await test("layout: nothing touches the edges, for every category and format, with a very long title and artist, every platform ticked and French text; the QR still scans", async () => {
  const LONG = { title: "Ma chérie, reviens à la maison avant la fin de la saison des pluies et des grandes vagues", artist: "Les Frères Essomba & The Douala Orchestra of Cameroon Mbarga Atangana" };
  for (const category of CATEGORIES) for (const [format, [w, h]] of Object.entries(SIZES)) {
    const b = await RENDER.renderPromoPng({ ...base, ...LONG, category, format, locale: "fr", theme: MODEL.CATEGORY_DEFAULT_THEME[category], platforms: ["spotify", "audiomack", "youtube", "deezer"], coverDataUrl: await solid("#ff00ff") });
    const bad = await bandsClear(b, w, h);
    assert.equal(bad, null, `${category}/${format}: content reaches the edge (${bad})`);
    assert.equal((await decode(b))?.data, URL_A, `${category}/${format}: QR scans`);
  }
});
await test("layout: with no cover, no WhatsApp number, no payments and no platforms every category still lays out cleanly and the QR scans", async () => {
  for (const category of CATEGORIES) for (const [format, [w, h]] of Object.entries(SIZES)) {
    const b = await RENDER.renderPromoPng({ ...base, category, format, theme: MODEL.CATEGORY_DEFAULT_THEME[category], whatsapp: null, payments: [], platforms: [], coverDataUrl: null });
    assert.equal(await bandsClear(b, w, h), null, `${category}/${format}`);
    assert.equal((await decode(b))?.data, URL_A, `${category}/${format}: QR scans`);
  }
});

await test("legibility: on Now Playing's dark stage the footer, contact line and QR label stay light in EVERY theme (the light themes' dark ink would vanish there), in all three formats", async () => {
  const light = (r, g, b) => r > 190 && g > 190 && b > 190;
  const REGION = { square: { left: 150, top: 960, width: 480, height: 90 }, portrait: { left: 150, top: 1810, width: 780, height: 90 }, landscape: { left: 80, top: 940, width: 600, height: 110 } };
  for (const theme of ["sunset_orange", "rose_pink", "champagne_gold", "silver", "warm_cream", "monochrome", "midnight_black"]) for (const format of FORMATS) {
    const b = await RENDER.renderPromoPng({ ...base, category: "now_playing", format, theme, platforms: [], coverDataUrl: null });
    const n = await count(b, light, REGION[format]);
    assert.ok(n > 250, `${theme}/${format}: footer text pixels ${n}`);
  }
  assert.match(read("src/lib/music/promo/render.tsx"), /const STAGE_TEXT = "#E8E8EE"/);
});

// ------------------------------------------------------------------ 12. fonts and the Ringo brand
await test("font: Montserrat ExtraBold is embedded exactly (the base64 decodes to the TTF in the repository, same SHA-256), with its SIL OFL licence next to it", () => {
  const ttf = fs.readFileSync(path.join(REPO, "src/assets/fonts/promo/Montserrat-ExtraBold.ttf"));
  const FD = L.load("lib/music/promo/fontData.ts").PROMO_FONT_BASE64;
  assert.equal(Buffer.from(FD.montserratExtraBold, "base64").equals(ttf), true, "the embedded string is exactly the TTF");
  assert.equal(sha256(ttf), "d3ac6a843d3ba6d5cafd44cf39e437055c8aed7e261010f595f57d3c7b3e2c1b");
  assert.match(read("src/lib/music/promo/fontData.ts"), /d3ac6a843d3ba6d5cafd44cf39e437055c8aed7e261010f595f57d3c7b3e2c1b/);
  const ofl = read("src/assets/fonts/promo/OFL-Montserrat.txt");
  assert.match(ofl, /SIL OPEN FONT LICENSE Version 1\.1/i); assert.match(ofl, /Montserrat/);
  assert.match(read("src/assets/fonts/promo/README.md"), /OFL|Open Font License/i);
  assert.match(read("src/lib/music/promo/render.tsx"), /name: "Montserrat", data: ab\(PROMO_FONT_BASE64\.montserratExtraBold\), weight: 800/);
});
await test("branding: Ringo Connect is clearly on every category (the official lockup on a white chip, the QR code and the exact two-line footer), independent of the platform selection", async () => {
  const src = read("src/lib/music/promo/render.tsx");
  assert.match(src, /RINGO_LOGO/); assert.match(src, /\{m\.footerTitle\}/); assert.match(src, /\{m\.footerUrl\}/);
  assert.match(read("src/lib/music/promo/model.ts"), /FOOTER_TITLE = "Powered by Ringo Connect"/); assert.match(read("src/lib/music/promo/model.ts"), /FOOTER_URL = "www\.ringoconnectltd\.com"/);
  // the Ringo lockup's indigo "R" is visible in every category, with or without platforms
  const isRingoIndigo = (r, g, b) => Math.abs(r - 79) < 28 && Math.abs(g - 70) < 28 && Math.abs(b - 229) < 28;
  for (const category of CATEGORIES) for (const platforms of [[], ["spotify", "youtube", "deezer", "audiomack"]]) {
    const b = await RENDER.renderPromoPng({ ...base, category, theme: category === "now_available" ? "silver" : MODEL.CATEGORY_DEFAULT_THEME[category], platforms, coverDataUrl: null });
    assert.ok(await count(b, isRingoIndigo) > 120, `${category}/${platforms.length}: the Ringo Connect mark is drawn`);
  }
  assert.deepEqual(MODEL.promoModel({ ...base, category: "out_now", platforms: [] }).platforms, [], "Ringo is not a 'platform' in the selection: it is always there");
});

// ------------------------------------------------------------------ 13. the API: owner only, promotable songs only, read-only, every choice validated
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
await test("api: the owner gets the flyer PNG for their own promotable song in every category and format, with the exact size, the song's own QR, and a download header only when asked; nothing is stored or written", async () => {
  const r = routeRun({ cover: await solid("#ff00ff") });
  for (const category of CATEGORIES) for (const [format, [w, h]] of Object.entries(SIZES)) {
    const res = await call(r, UUID_T, `?category=${category}&format=${format}&theme=royal_purple&platforms=spotify,youtube&lang=fr`);
    assert.equal(res.status, 200, `${category}/${format}`); assert.equal(res.headers.get("content-type"), "image/png"); assert.match(res.headers.get("cache-control"), /private/);
    assert.equal(res.headers.get("content-disposition"), null, "preview: no download header");
    const buf = Buffer.from(await res.arrayBuffer());
    const meta = await sharp(buf).metadata();
    assert.deepEqual([meta.width, meta.height], [w, h], `${category}/${format}`);
    assert.equal((await decode(buf)).data, `https://ringoconnectltd.com/m/ayanova/track/${UUID_T}`, `${category}/${format}: the QR is this song's page`);
    assert.ok(await count(buf, isMagenta) > 1500, `${category}/${format}: the cover is on it`);
  }
  const dl = await call(r, UUID_T, "?category=now_playing&format=portrait&download=1");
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
await test("api: every choice is validated server-side: unknown category / theme / format fall back, unknown or Apple Music platforms are ignored, platforms are ignored for Now Available and New Music, and the old tag / style parameters are harmless", async () => {
  const r = routeRun({ tracks: [{ ...track, id: UUID_T, artist_name: "Stage Name" }] });
  const get = async (qs) => Buffer.from(await (await call(r, UUID_T, qs)).arrayBuffer());
  const out = await get("?category=out_now&format=square&theme=champagne_gold");
  assert.equal(md5(await get("")), md5(out), "no parameters = Out Now, square, its own theme");
  assert.equal(md5(await get("?category=hacked&format=huge&theme=<x>")), md5(await get("?category=out_now&format=square&theme=champagne_gold")), "unknown values fall back (an unknown theme becomes the category's own style)");
  assert.equal(md5(await get("?category=out_now&theme=paper")), md5(await get("?category=out_now&theme=warm_cream")), "the old 'paper' style still works");
  assert.equal(md5(await get("?category=out_now&platforms=apple_music,tidal,../x,<b>")), md5(await get("?category=out_now&platforms=")), "unknown platforms (incl. Apple Music) are ignored");
  assert.notEqual(md5(await get("?category=out_now&platforms=spotify")), md5(await get("?category=out_now&platforms=")), "a ticked platform is drawn");
  assert.equal(md5(await get("?category=now_playing&platforms=SPOTIFY,spotify")), md5(await get("?category=now_playing&platforms=spotify")), "case and duplicates do not matter");
  for (const c of ["now_available", "new_music"]) assert.equal(md5(await get(`?category=${c}&platforms=spotify,youtube,deezer,audiomack`)), md5(await get(`?category=${c}`)), `${c}: platforms are ignored by the API`);
  assert.equal(md5(await get("?category=new_music&presave=1&presave=true&release_date=2027-01-01")), md5(await get("?category=new_music")), "a pre-save cannot be switched on from the query string");
  assert.equal(md5(await get("?category=out_now&title=HACKED&artist=HACKED&url=https://evil.example&whatsapp=1&payments=x&tag=2")), md5(out), "content parameters and the old tag change nothing");
  assert.equal((await decode(await get("?category=out_now&title=HACKED&url=https://evil.example"))).data, `https://ringoconnectltd.com/m/ayanova/track/${UUID_T}`, "the QR can only ever be this song's page");
  const stage = await RENDER.renderPromoPng({ ...base, artist: "Stage Name", title: "Midnight Drive", url: `https://ringoconnectltd.com/m/ayanova/track/${UUID_T}` });
  assert.equal(md5(out), md5(stage), "the flyer used the song's artist name, track.artist_name -> profile name -> username");
});

// ------------------------------------------------------------------ 14. the dashboard
const dashLoader = (locale, pathname = "/dashboard/music/promotion") => makeLoader({
  "@/components/LanguageProvider": { useLanguage: () => ({ locale, t: T[locale] }) },
  "lucide-react": new Proxy({}, { get: (_, n) => (p) => React.createElement("svg", { "data-i": String(n) }) }),
  "next/link": { __esModule: true, default: (p) => React.createElement("a", { href: p.href, className: p.className }, p.children) },
  "next/navigation": { usePathname: () => pathname },
  "@/components/dashboard/SectionTabs": { __esModule: true, default: (p) => React.createElement("nav", null, p.tabs.map((x) => React.createElement("a", { key: x.href, href: x.href, "data-active": String(p.isActive(x.href, x.exact)) }, x.label))) },
});
await test("dashboard: Artwork Studio is its own main-menu entry (EN + FR), no longer a tab inside Music, and every other Music tab is unchanged", () => {
  for (const [locale, label] of [["en", "Promotion"], ["fr", "Promotion"]]) {
    const html = renderToStaticMarkup(React.createElement(dashLoader(locale).load("components/music/MusicTabs.tsx").default));
    assert.ok(!html.includes("/dashboard/music/promotion") && !html.includes(`>${label}<`), `${locale}: the old Music tab is gone`);
    for (const href of ["/dashboard/music", "/dashboard/music/orders", "/dashboard/music/sales", "/dashboard/music/customers", "/dashboard/music/earnings"]) assert.ok(html.includes(`href="${href}"`), href);
  }
  assert.equal(T.en.nav.artworkStudio, "Artwork Studio"); assert.equal(T.fr.nav.artworkStudio, "Studio Artwork");
  const shell = read("src/components/dashboard/DashboardShell.tsx");
  assert.match(shell, /href: "\/dashboard\/music\/promotion", label: t\.nav\.artworkStudio, icon: Palette, core: false/, "the shell lists Artwork Studio");
  assert.ok(shell.indexOf('href: "/dashboard/music/promotion"') > shell.indexOf("isMusic && !organization?.isStaff"), "shown under the same condition as Music itself");
  assert.match(shell, /except: "\/dashboard\/music\/promotion"/, "Music is not highlighted on the Promotion page");
  assert.equal((shell.match(/\/dashboard\/music\/promotion"/g) || []).length, 2, "one entry only (plus the Music exclusion): no duplicate navigation");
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
await test("dashboard: the studio offers the four categories, twelve styles, the formats, a live preview of the real PNG and a full-resolution download (EN + FR); platform ticks exist for Out Now and never offer Apple Music", () => {
  const props = { trackId: UUID_T, title: "Midnight Drive", artist: "Aya Nova", url: "ringoconnectltd.com/m/ayanova/track/" + UUID_T, whatsapp: "+237 677 12 34 56", payments: ["MTN Mobile Money", "Orange Money"], coverUsable: true };
  const en = renderToStaticMarkup(React.createElement(dashLoader("en").load("components/music/promo/PromoStudio.tsx").default, props));
  for (const s of ["Out Now", "Now Available", "New Music", "Now Playing", "Promotion type", "Ringo Indigo", "Midnight Black", "Royal Purple", "Electric Blue", "Emerald Green", "Sunset Orange", "Burgundy", "Rose Pink", "Champagne Gold", "Silver", "Warm Cream", "Monochrome", "Square", "Portrait", "Landscape", "Download PNG", "1080 × 1080 px", "Streaming platforms", "Spotify", "Audiomack", "YouTube", "Deezer", "+237 677 12 34 56", "MTN Mobile Money · Orange Money"]) assert.ok(en.includes(s), s);
  assert.doesNotMatch(en, /Apple Music|NEW RELEASE|New release/i);
  assert.match(en, new RegExp(`src="/api/music/promo/${UUID_T}\\?category=out_now&amp;format=square&amp;theme=champagne_gold&amp;lang=en&amp;r=0"`), "the preview is the real PNG, opening with the category's own theme");
  assert.match(en, new RegExp(`href="/api/music/promo/${UUID_T}\\?category=out_now&amp;format=square&amp;theme=champagne_gold&amp;lang=en&amp;download=1"`));
  const fr = renderToStaticMarkup(React.createElement(dashLoader("fr").load("components/music/promo/PromoStudio.tsx").default, { ...props, whatsapp: null, coverUsable: false })).replace(/&#x27;/g, "'");
  for (const s of ["Disponible", "Désormais disponible", "Nouveauté musicale", "En écoute", "Type de promotion", "Noir minuit", "Crème chaude", "Plateformes de streaming", "Carré", "Paysage", "Télécharger en PNG", "Aucun numéro WhatsApp", "pochette"]) assert.ok(fr.includes(s), s);
  assert.match(fr, /lang=fr/, "the flyer language follows the interface language");
  const studio = read("src/components/music/promo/PromoStudio.tsx");
  assert.match(studio, /categoryAllowsPlatforms\(category\)/, "platform controls are tied to the category rule");
  assert.match(studio, /showPlatforms \? \(/); assert.match(studio, /platformsNote/, "the other categories explain why no platform appears");
  assert.equal(T.en.music.promo.platformsNote.now_available.includes("MTN Mobile Money and Orange Money"), true);
});

// ------------------------------------------------------------------ 15. nothing else changed
await test("scope: only the Promo Studio files exist or changed; the music payments, orders, delivery, certificate, shop, checkout, profile, auth, SQL and config are untouched", () => {
  // This feature is finished and pinned to its own commit (like the other finished phases): the scope is what THAT commit changed
  // relative to where it started, so later, unrelated work in the tree cannot trip it. Before the commit exists (the feature still
  // being built) it falls back to the working tree.
  const END = (() => { try { git("cat-file -e c029d78"); return "c029d78"; } catch { return null; } })();
  const range = END ? `${BASE} ${END}` : BASE;
  const changed = [...git(`diff --name-only ${range}`).split("\n"), ...(END ? [] : git("ls-files --others --exclude-standard").split("\n"))].map((s) => s.trim()).filter(Boolean);
  const ok = (f) => /^src\/lib\/music\/promo\//.test(f) || /^src\/components\/music\/promo\//.test(f) || /^src\/app\/dashboard\/music\/promotion\//.test(f) || /^src\/app\/api\/music\/promo\//.test(f)
    || /^src\/assets\/fonts\/promo\//.test(f) || f === "docs/music-presave-requirements.md"
    || /^scripts\/tests\/(musicPromo\.test|musicPromoFiles)\.mjs$/.test(f) || /^scripts\/tests\/[A-Za-z]+\.test\.mjs$/.test(f)
    || ["src/lib/i18n/translations.en.ts", "src/lib/i18n/translations.fr.ts"].includes(f);
  assert.deepEqual(changed.filter((f) => !ok(f)), [], "no file outside the feature");
  const guardTests = changed.filter((f) => /^scripts\/tests\/[A-Za-z]+\.test\.mjs$/.test(f) && f !== "scripts/tests/musicPromo.test.mjs");
  for (const f of guardTests) {
    const added = git(`diff -U0 ${range} -- ${f}`).split("\n").filter((l) => /^\+/.test(l) && !/^\+\+\+/.test(l)).join("\n");
    assert.match(added, /MUSIC_PROMO_FILES/, `${f}: only registers the promo files in an existing scope guard`);
  }
  const protectedNow = ["src/lib/musicOrderPayment.ts", "src/lib/fapshi.ts", "src/app/api/music/orders", "src/lib/music/delivery", "src/lib/music/certificate", "src/lib/music/access", "src/components/music/MusicStorePage.tsx", "src/components/music/MusicSongCheckout.tsx", "src/components/music/MusicTabs.tsx", "src/lib/music/promo/eligibility.ts", "src/lib/music/promo/cover.ts", "src/lib/music/promo/phone.ts", "src/lib/music/promo/urls.ts", "src/lib/music/promo/qr.ts", "src/lib/music/promo/paymentLogos.ts", "src/app/dashboard/music/promotion", "src/components/music/promo/PromoSongList.tsx", "supabase", "package.json", "package-lock.json", "next.config.js", "vercel.json"].filter((p) => fs.existsSync(path.join(REPO, p)));
  assert.equal(git(`diff --name-only ${range} -- ${protectedNow.join(" ")}`).trim(), "", "no protected file differs from the starting revision");
  // translations: the only lines that change are inside the promo block (this feature's own text); everything else is byte-identical
  const strip = (s) => s.replace(/\r\n/g, "\n").replace(/\n      promo: \{\n[\s\S]*?\n      certificate: \{/, "\n      certificate: {");
  for (const f of ["src/lib/i18n/translations.en.ts", "src/lib/i18n/translations.fr.ts"]) {
    assert.equal(strip(END ? git(`show ${END}:${f}`) : read(f)), strip(git(`show ${BASE}:${f}`)), `${f}: outside the promo block nothing changed`);
  }
  assert.equal(git(`diff --name-only ${range} -- supabase`).trim(), "", "no migration, no schema change");
});
await test("no external service: the feature code calls no AI image service and no QR service; the only network access is the cover download from this project's own Supabase storage; nothing is written", () => {
  const files = ["cover", "eligibility", "model", "paymentLogos", "phone", "qr", "render", "urls", "themes", "platforms", "platformLogos"].map((n) => `src/lib/music/promo/${n}.${n === "render" ? "tsx" : "ts"}`).concat(["src/app/api/music/promo/[id]/route.ts", "src/components/music/promo/PromoStudio.tsx"]);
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
await test("footer: exactly 'Powered by Ringo Connect' / 'www.ringoconnectltd.com' with NO http:// or https://, in every category, format, theme and language; no protocol is printed anywhere on the flyer", () => {
  for (const category of CATEGORIES) for (const format of MODEL.PROMO_FORMATS) for (const theme of MODEL.PROMO_THEMES) for (const locale of ["en", "fr"]) {
    const m = MODEL.promoModel({ ...base, category, format, theme, locale, platforms: ["spotify"] });
    assert.deepEqual([m.footerTitle, m.footerUrl], ["Powered by Ringo Connect", "www.ringoconnectltd.com"], `${category}/${format}/${theme}/${locale}`);
    for (const [key, value] of Object.entries(m)) if (typeof value === "string") assert.doesNotMatch(value, /:\/\//, `${category}/${format}/${theme}/${locale}: ${key} prints a protocol`);
  }
  assert.match(read("src/lib/music/promo/model.ts"), /export const FOOTER_URL = "www\.ringoconnectltd\.com";/);
  const draw = read("src/lib/music/promo/render.tsx");
  assert.doesNotMatch(draw.replace(/^\s*\/\/.*$/gm, ""), /["'`]https?:\/\//, "the renderer holds no http(s) string literal");
  for (const loc of ["en", "fr"]) assert.doesNotMatch(JSON.stringify(T[loc].music.promo, (k, v) => (typeof v === "function" ? v("A", "B", "C") : v)), /:\/\/|www\./i, `${loc}: the promo copy holds no URL (the footer is not a translation)`);
});

console.log(`\nmusicPromo: ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log("\nFAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
  process.exit(1);
}
