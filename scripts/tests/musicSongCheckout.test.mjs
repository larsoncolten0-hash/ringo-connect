// The song checkout (MusicSongCheckout) mirrors the Business & E-commerce checkout for music: header, product box, quantity stepper, details, note for the artist,
// MTN / Orange pills, Mobile Money number and the pay bar. No note field (nothing stores it) and no Ringo Protection. The real component is rendered in EN and FR; the wiring in MusicStorePage is checked
// at source level (it must keep using the existing music order / pay / pay-status routes and the required email).
//   Run:  node scripts/tests/musicSongCheckout.test.mjs
import fs from "fs";
import path from "path";
import assert from "assert";
import vm from "vm";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const SRC = path.join(REPO, "src");
const jiti = require("jiti")(import.meta.url, { alias: { "@": SRC }, interopDefault: true, cache: false });
const { transform } = require("sucrase");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const en = jiti(path.join(SRC, "lib/i18n/translations.en.ts"));
const fr = jiti(path.join(SRC, "lib/i18n/translations.fr.ts"));
const dict = { en: en.default ?? en.translations ?? en, fr: fr.default ?? fr.translations ?? fr };
const T = (l) => dict[l].translations ?? dict[l].en ?? dict[l].fr ?? dict[l];

let LOCALE = "en";
const shims = {
  "react": React,
  "lucide-react": new Proxy({}, { get: (_, n) => (props) => React.createElement("svg", { "data-icon": String(n), ...props }) }),
  "@/components/LanguageProvider": { useLanguage: () => ({ locale: LOCALE, t: T(LOCALE), setLocale() {} }) },
};
function load(rel) {
  const file = path.join(SRC, rel);
  const code = transform(fs.readFileSync(file, "utf8"), { transforms: ["typescript", "jsx", "imports"] }).code;
  const mod = { exports: {} };
  const req = (id) => (id in shims ? shims[id] : id.startsWith("@/") ? jiti(path.join(SRC, id.slice(2))) : require(id));
  vm.runInThisContext(`(function(require, module, exports, React){${code}\n})`)(req, mod, mod.exports, React);
  return mod.exports.default;
}
const Checkout = load("components/music/MusicSongCheckout.tsx");

const base = {
  song: { name: "Midnight Drive", artist: "Aya Nova", image: "/cover.jpg", unitPrice: 1500 },
  currency: "XAF", quantity: 1, onQuantity() {}, name: "", phone: "", email: "", note: "", payPhone: "", medium: "mobile money",
  onChange() {}, onMedium() {}, submitting: false, error: "", onSubmit() {}, onBack() {}, accent: "#F2B705",
};
const html = (props = {}, lang = "en") => { LOCALE = lang; return renderToStaticMarkup(React.createElement(Checkout, { ...base, ...props })).replace(/&#x27;/g, "'").replace(/ | /g, " "); };

let passed = 0;
const failures = [];
const test = (name, fn) => { try { fn(); passed++; } catch (e) { failures.push(`${name}\n    ${String(e.message).split("\n").join("\n    ")}`); } };

test("header: Checkout / Sold by Ringo Connect Ltd, with the song summary (cover, title, artist, price)", () => {
  const h = html();
  assert.match(h, /Checkout/); assert.match(h, /Sold by Ringo Connect Ltd/);
  assert.match(h, /src="\/cover\.jpg"/); assert.match(h, /Midnight Drive/); assert.match(h, /Aya Nova/); assert.match(h, /1[\s,.]?500/);
});
test("quantity stepper: minus, a boxed number and plus; the total and the pay button follow the quantity", () => {
  const one = html({ quantity: 1 }), three = html({ quantity: 3 });
  assert.match(one, /aria-label="Decrease quantity"|aria-label="[^"]*[Dd]ecrease[^"]*"/); assert.match(one, /aria-label="[^"]*[Ii]ncrease[^"]*"/);
  assert.match(one, /disabled=""[^>]*aria-label="[^"]*[Dd]ecrease|aria-label="[^"]*[Dd]ecrease[^"]*"[^>]*disabled=""/, "cannot go below 1");
  assert.match(three, /tabular-nums[^>]*>3</);
  assert.match(three, /Pay [^<]*4[\s,.]?500/, "3 x 1500 = 4500 on the pay button");
  assert.match(three, /Total[\s\S]*4[\s,.]?500/);
});
test("details: Full name, Phone number and a REQUIRED email; there is NO note field (the order API cannot store one)", () => {
  const h = html();
  assert.match(h, /Full name/); assert.match(h, /Phone number/);
  assert.match(h, /Email \(required/); assert.match(h, /type="email"[^>]*required=""|required=""[^>]*type="email"/);
  assert.ok(!/<textarea/.test(h) && !/Note for|Note pour/i.test(h) && !/Note for|Note pour/i.test(html({}, "fr")), "no note field in EN or FR");
  assert.ok(!/noteForArtist/.test(fs.readFileSync(path.join(SRC, "lib/i18n/translations.en.ts"), "utf8") + fs.readFileSync(path.join(SRC, "lib/i18n/translations.fr.ts"), "utf8")), "no unused note translations");
});
test("payment: MTN Mobile Money and Orange Money pills with the selected one marked, a Mobile Money number and the secure note", () => {
  const h = html({ medium: "orange money" });
  assert.match(h, /role="radiogroup"/); assert.match(h, /MTN MoMo/); assert.match(h, /Orange Money/);
  assert.match(h, /aria-checked="true"[^>]*>Orange Money/); assert.match(h, /aria-checked="false"[^>]*>MTN MoMo/);
  assert.match(h, /Mobile Money number/); assert.match(h, /placeholder="6XX XX XX XX"/); assert.match(h, /Secure Mobile Money payment/);
});
test("no Ringo Protection anywhere in the song checkout (rendered or source)", () => {
  const src = fs.readFileSync(path.join(SRC, "components/music/MusicSongCheckout.tsx"), "utf8");
  for (const h of [html(), html({}, "fr")]) assert.ok(!/protection|ShieldCheck/i.test(h), "rendered");
  assert.ok(!/protection|Shield/i.test(src.replace(/^\/\/.*$/gm, "")), "source (comments aside)");
});
test("submitting disables the controls and shows the busy pay button; an error is announced", () => {
  const h = html({ submitting: true, error: "Boom" });
  assert.match(h, /aria-busy="true"/); assert.match(h, /role="alert"[^>]*>Boom/); assert.match(h, /animate-spin/);
});
test("the shop checkout and the music backend are untouched", () => {
  const store = fs.readFileSync(path.join(SRC, "components/music/MusicStorePage.tsx"), "utf8");
  assert.match(store, /fetch\("\/api\/music\/orders"/); assert.match(store, /\/api\/music\/orders\/\$\{orderId\}\/pay`/); assert.match(store, /pay-status/);
  assert.match(store, /isValidDeliveryEmail\(email\)/, "the email is still required for a song");
  assert.match(store, /songCheckout/); assert.match(store, /<MusicSongCheckout/);
  assert.match(store, /l\.itemType === "song" \? l\.quantity : 1/, "N copies are N server-priced song lines (the server sells a song one copy per line)");
  const shop = fs.readFileSync(path.join(SRC, "components/checkout/ProductCheckout.tsx"), "utf8");
  assert.ok(!/MusicSongCheckout/.test(shop));
});

console.log(`\nmusicSongCheckout: ${passed} passed, ${failures.length} failed`);
if (failures.length) { console.log("\nFAILURES:\n" + failures.map((f) => " - " + f).join("\n")); process.exit(1); }
