// Music & Entertainment artist shop: artists run an independent Shop (/{username}/shop) on the EXISTING e-commerce system (products, product_orders, the Shop checkout, stock, commerce earnings and payouts)
// and get the existing Business Toolkit, while songs, releases, tickets and the whole Music payment / delivery system stay exactly as they were.
// This suite proves: the protected Music files are byte-for-byte untouched; the three migrations change only what they claim (create_product_order is verbatim except one block); the access rules
// (category lists, redirects, eligibility, Ringo Protection still refused, digital products refused on a music shop); the shop-name rules and API; and the merch entry point moved to the Shop.
//   Run:  node scripts/tests/musicShop.test.mjs
import fs from "fs";
import path from "path";
import vm from "vm";
import assert from "assert";
import { execSync } from "child_process";
import { createRequire } from "module";
import { createHash } from "crypto";
import { MUSIC_CERTIFICATE_FILES } from "./musicCertificateFiles.mjs"; // the appreciation certificate (a later, separately approved change) edits one protected file on purpose: its exact files are judged by its own suite
import { MUSIC_PROMO_FILES } from "./musicPromoFiles.mjs"; // Ringo Music Promo Studio: its exact files are exempt
import { MUSIC_DELIVERY_RELIABILITY_FILES } from "./musicDeliveryReliabilityFiles.mjs"; // delivery reliability pass: the exact protected files it changes on purpose are exempt
import { fileURLToPath } from "url";
import { PAYMENT_RELIABILITY_FILES } from "./paymentReliabilityFiles.mjs"; // Payment Reliability project: its exact files are exempt

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const SRC = path.join(REPO, "src");
const jiti = require("jiti")(import.meta.url, { alias: { "@": SRC }, interopDefault: true, cache: false });
const { transform } = require("sucrase");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8").replace(/\r\n/g, "\n");
const git = (args) => execSync(`git ${args}`, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const BASE = (() => { try { git("cat-file -e 3db263c"); return "3db263c"; } catch { return "HEAD"; } })(); // the revision this work started from

let passed = 0;
const failures = [];
const test = async (name, fn) => { try { await fn(); passed++; } catch (e) { failures.push(`${name}\n    ${String(e.message).split("\n").join("\n    ")}`); } };

// ------------------------------------------------------------------ 1. the Music payment and delivery system is untouched
await test("protected Music payment / delivery / access / receipt / email files and migrations are not modified (compared with the starting revision)", () => {
  const tracked = git(`ls-tree -r --name-only ${BASE}`).split("\n").filter(Boolean);
  const protectedRe = /^(src\/lib\/music\/|src\/app\/api\/music\/|src\/app\/api\/customer\/music|src\/app\/api\/cron\/music|src\/lib\/musicOrderPayment|src\/lib\/musicReceipt|src\/lib\/email\/(sendMusicOrderReceipt|provider)|src\/app\/m\/\[username\]\/receipt\/|src\/components\/music\/(MusicSongCheckout|ReceiptPageView|ReceiptLocked|MusicReceiptView)\.tsx|supabase\/migrations\/.*music)/;
  const files = tracked.filter((f) => protectedRe.test(f) && !MUSIC_CERTIFICATE_FILES.has(f) && !MUSIC_PROMO_FILES.has(f) && !MUSIC_DELIVERY_RELIABILITY_FILES.has(f) && !PAYMENT_RELIABILITY_FILES.has(f));
  assert.ok(tracked.filter((f) => protectedRe.test(f)).length >= 40, `expected the protected set to be found (${files.length})`); // counted before the exact-file exemptions above
  const changed = git(`status --short -uall -- ${files.map((f) => JSON.stringify(f)).join(" ")}`).split("\n").filter((l) => l.trim()); // uncommitted changes to them
  assert.deepEqual(changed, [], "no protected Music file is modified, added or deleted");
  const committed = git(`diff --name-only ${BASE} -- ${files.map((f) => JSON.stringify(f)).join(" ")}`).split("\n").filter(Boolean); // committed or not, against the starting revision
  assert.deepEqual(committed, []);
});
await test("the only Music Store file touched is MusicStorePage.tsx, and only for the merch entry point (songs, releases, tickets, support, checkout, polling and payment calls are the same)", () => {
  const diff = git(`diff -U0 ${BASE} -- src/components/music/MusicStorePage.tsx`).split("\n").filter((l) => /^[-+]/.test(l) && !/^(---|\+\+\+)/.test(l));
  const removed = diff.filter((l) => l[0] === "-").join("\n");
  const addedLines = diff.filter((l) => l[0] === "+").join("\n");
  // "not removed" means not removed for good: a line that is re-indented or rewritten (the payment reliability work) and still present counts as kept.
  const times = (s, k) => s.split(k).length - 1;
  for (const keep of ["/api/music/orders", "pay-status", "isValidDeliveryEmail", "startMobileMoneyPayment", "access_key", "x-order-key", "orderKey"]) assert.ok(times(removed, keep) <= times(addedLines, keep), `${keep} was not removed (every removed occurrence was re-added)`);
  const store = read("src/components/music/MusicStorePage.tsx");
  assert.match(store, /fetch\("\/api\/music\/orders"/); assert.match(store, /\/api\/music\/orders\/\$\{orderId\}\/pay`/); assert.match(store, /isValidDeliveryEmail\(email\)/);
  assert.ok(!/addToCart\(\{ itemType: "merch"/.test(store), "the merch grid no longer fills the song cart");
  assert.match(store, /href=\{`\/\$\{profile\.username\}\/item\/\$\{p\.id\}`\}/, "each merch card opens the product in the Shop");
  assert.match(store, /window\.location\.replace\(`\/\$\{profile\.username\}\/item\/\$\{p\.id\}`\)/, "an old ?add=merch link lands on the Shop product");
});

// ------------------------------------------------------------------ 2. the three migrations
await test("migration 1: create_product_order() is a VERBATIM copy of the current function except the three-line music refusal", () => {
  const src = read("supabase/migrations/2026-11-14_digital_products_foundation.sql");
  const m = read("supabase/migrations/2027-01-19_music_shop_product_orders.sql");
  const grab = (s, head) => { const a = s.indexOf(head); assert.ok(a >= 0, head); return s.slice(a, s.indexOf("end $$;", a) + 7); };
  const OLD_HEAD = "create or replace function create_product_order(", NEW_HEAD = "create or replace function public.create_product_order(";
  const before = grab(src, OLD_HEAD), after = grab(m, NEW_HEAD);
  const block = "  if v_profile.category = 'music_entertainment' or 'music_entertainment' = any(coalesce(v_profile.categories, '{}')) then\n    raise exception 'music_profile_not_supported';\n  end if;\n";
  assert.equal(before.split(block).length, 2, "the block exists exactly once in the current definition");
  assert.equal(after, before.replace(OLD_HEAD, NEW_HEAD).replace(block, ""), "after == before with the schema named in the declaration and minus that block, byte for byte");
  assert.equal(m.split(OLD_HEAD).length, 1, "the declaration never relies on the session search_path (no unqualified create or replace function create_product_order)");
  assert.ok(!/music_profile_not_supported/.test(after));
  for (const gate of ["commerce_disabled", "payment_provider_unavailable", "profile_unavailable", "commerce_currency_unsupported", "too_many_open_orders", "insufficient_stock", "product_unavailable", "invalid_quantity", "quantity_exceeds_max", "pg_advisory_xact_lock", "security definer"]) assert.ok(after.includes(gate), `gate kept: ${gate}`);
  assert.match(m, /revoke all on function public\.create_product_order\(uuid, uuid, int, uuid, text, text, text, text, int\) from public, anon, authenticated;/);
  assert.match(m, /grant execute on function public\.create_product_order\(uuid, uuid, int, uuid, text, text, text, text, int\) to service_role;/);
  assert.ok(!/(function|on function) create_product_order\(/.test(m.replace(/^--.*$/gm, "")), "no unqualified DDL on the function anywhere in the file");
  assert.ok(!/\bdrop\b|\bdelete\b|\btruncate\b|alter table/i.test(m.replace(/^--.*$/gm, "")), "no destructive statement");
  // nothing after the 2026-11-14 migration redefines it (so that IS the current definition)
  const later = fs.readdirSync(path.join(REPO, "supabase/migrations")).filter((f) => f > "2026-11-14_digital_products_foundation.sql" && !f.startsWith("2027-01-19")).filter((f) => /create or replace function (public\.)?create_product_order\(/.test(read("supabase/migrations/" + f)));
  assert.deepEqual(later, [], "no later migration redefines create_product_order");
});
await test("migration 1 protects production: it compares the LIVE function with the repository original before replacing anything, and its documentation points at real files", () => {
  const src = read("supabase/migrations/2026-11-14_digital_products_foundation.sql");
  const m = read("supabase/migrations/2027-01-19_music_shop_product_orders.sql");
  const a = src.indexOf("create or replace function create_product_order(");
  const fn = src.slice(a, src.indexOf("end $$;", a) + 7);
  const originalBody = fn.slice(fn.indexOf("as $$") + 5, fn.lastIndexOf("$$;"));
  const md5 = (t) => createHash("md5").update(t).digest("hex");
  const block = "  if v_profile.category = 'music_entertainment' or 'music_entertainment' = any(coalesce(v_profile.categories, '{}')) then\n    raise exception 'music_profile_not_supported';\n  end if;\n";
  const newBody = originalBody.replace(block, "");
  assert.equal(originalBody.length, 4838, "the repository original is the 4838-character body production reported");
  assert.equal(md5(originalBody), "db87ffc1c93e8f8e122e2b7a06e8d64f", "...with the md5 production reported (carriage returns removed)");
  assert.ok(m.includes(`c_orig_md5 constant text := '${md5(originalBody)}'`) && m.includes(`c_orig_len constant int  := ${originalBody.length};`), "the precondition's expected fingerprint IS the repository original's");
  assert.ok(m.includes(`c_new_md5  constant text := '${md5(newBody)}'`) && m.includes(`c_new_len  constant int  := ${newBody.length};`), "the migrated fingerprint IS the original minus the approved three lines");
  assert.ok(m.includes(`md5(v_src) <> '${md5(newBody)}' or length(v_src) <> ${newBody.length}`), "the postcondition verifies what was installed against that fingerprint");
  assert.ok(!/\$orig\$|\$blk\$/.test(m), "no pasted copy of the function is embedded for the live function to be compared with (it could pick up line endings or altered characters in a SQL editor)");
  assert.ok(m.includes("replace(p.prosrc, E'\\r', '')") && !/replace\([^)]*E'\\n'/.test(m), "only carriage returns are normalised");
  assert.ok(m.indexOf("do $pre$") < m.indexOf("create or replace function public.create_product_order("), "the precondition runs before the replacement");
  const sqlOnly = (s) => s.replace(/^--.*$/gm, "");
  assert.ok(!/has_function_privilege\(\s*'public'/i.test(sqlOnly(m)) && !/array\['public'/i.test(sqlOnly(read("supabase/support/2027-01-19_music_shop.verify.sql"))), "PUBLIC is never tested as an ordinary role: anon / authenticated also report a privilege inherited from PUBLIC");
  assert.ok(/has_function_privilege\('anon', c_fn, 'execute'\) or has_function_privilege\('authenticated', c_fn, 'execute'\)/.test(m), "the precondition checks anon and authenticated");
  for (const need of ["differs from the repository original", "is not security definer", "search_path = public, pg_temp", "can already execute create_product_order", "service_role cannot execute", "already the migrated version", "Nothing was changed"]) assert.ok(m.includes(need), need);
  assert.ok(!/musicShopMigrations/.test(m), "no reference to a test file that does not exist");
  for (const f of ["scripts/tests/musicShop.test.mjs", "scripts/tests/musicShopDb.test.mjs", "supabase/support/2027-01-19_music_shop.verify.sql"]) assert.ok(m.includes(f) || f.endsWith("verify.sql") && m.includes("2027-01-19_music_shop.verify.sql"), f);
  for (const f of ["musicShop.test.mjs", "musicShopDb.test.mjs"]) assert.ok(fs.existsSync(path.join(REPO, "scripts/tests", f)), `${f} exists`);
  assert.ok(!/music refusal/i.test(read("src/lib/productCheckout/eligibility.ts").replace(/^\s*\/\/.*music refusal here any more.*$/gm, "")), "no stale 'music refusal' comment is left");
});
await test("the read-only verification SQL exists, is one SELECT per result with no write, and covers function, privileges, merch eligibility, inventory, shop_name and the 40-character check", () => {
  const v = read("supabase/support/2027-01-19_music_shop.verify.sql");
  const code = v.replace(/^--.*$/gm, "");
  assert.ok(!/\b(insert|update|delete|drop|alter|create|truncate|grant|revoke)\b/i.test(code.replace(/'[^']*'/g, "''")), "read-only: no write or DDL statement");
  for (const need of ["create_product_order", "music_profile_not_supported", "has_function_privilege", "inv_start_tracking", "music_entertainment", "shop_name", "profiles_shop_name_len", "<= 40", "commerce_enabled"]) assert.ok(v.includes(need), need);
});
await test("migration 2: inventory category check widened by a guarded replace that works with or without the church migration, idempotent, privileges unchanged", () => {
  const m = read("supabase/migrations/2027-01-19b_music_shop_inventory.sql");
  const church = read("supabase/migrations/2027-01-15_church_inventory.sql");
  const orig = read("supabase/migrations/2026-12-04_inventory_stock_control.sql");
  assert.ok(orig.includes("select (p.category = 'business_ecommerce' or 'business_ecommerce' = any (coalesce(p.categories, '{}'::text[]))) into v_cat"), "the original line it replaces exists");
  assert.ok(m.includes("select (p.category = 'business_ecommerce' or 'business_ecommerce' = any (coalesce(p.categories, '{}'::text[]))) into v_cat"));
  assert.ok(m.includes("select (p.category in ('business_ecommerce', 'church_ministries') or coalesce(p.categories, '{}'::text[]) && array['business_ecommerce', 'church_ministries']) into v_cat"), "the church form it also recognises");
  assert.ok(church.includes("select (p.category in ('business_ecommerce', 'church_ministries') or coalesce(p.categories, '{}'::text[]) && array['business_ecommerce', 'church_ministries']) into v_cat"), "...is exactly what the church migration writes");
  assert.match(m, /raise exception 'precondition failed: the expected category line was not found/); assert.match(m, /already widened/);
  assert.match(m, /has_function_privilege\('anon'/); assert.ok(!/create or replace function|grant /i.test(m.replace(/^--.*$/gm, "")), "it edits the live definition; it creates and grants nothing new");
});
await test("migration 3: one nullable shop_name column + a 40-character CHECK, no backfill, no destructive statement", () => {
  const m = read("supabase/migrations/2027-01-19c_music_shop_name.sql");
  const sql = m.replace(/^--.*$/gm, "");
  assert.match(sql, /alter table public\.profiles add column if not exists shop_name text;/);
  assert.match(sql, /check \(shop_name is null or char_length\(shop_name\) <= 40\)/);
  assert.ok(!/not null|default|update\s|insert\s|drop\s|delete\s/i.test(sql.replace(/raise exception[^;]*;/g, "").replace(/postcondition failed[^']*/g, "")), "nullable, no default, no backfill, nothing dropped");
});
await test("all three migrations are marked NOT APPLIED / for owner approval and, with their read-only verify file, are the only SQL files this change adds", () => {
  for (const f of ["2027-01-19_music_shop_product_orders.sql", "2027-01-19b_music_shop_inventory.sql", "2027-01-19c_music_shop_name.sql"]) {
    const m = read("supabase/migrations/" + f);
    assert.match(m.split("\n")[0], /PROPOSED, NOT APPLIED\. FOR OWNER APPROVAL/); assert.match(m, /begin;/); assert.match(m, /commit;/);
  }
  const changedSql = [...git(`diff --name-only ${BASE} -- supabase`).split("\n"), ...git("ls-files --others --exclude-standard -- supabase").split("\n")].map((l) => l.trim()).filter(Boolean);
  assert.deepEqual([...new Set(changedSql)].sort(), ["supabase/migrations/2027-01-19_music_shop_product_orders.sql", "supabase/migrations/2027-01-19b_music_shop_inventory.sql", "supabase/migrations/2027-01-19c_music_shop_name.sql", "supabase/migrations/2027-01-20_music_supporter_name.sql", "supabase/support/2027-01-19_music_shop.verify.sql", "supabase/support/2027-01-20_music_supporter_name.verify.sql"]);
});

// ------------------------------------------------------------------ 3. category access
const DEC = jiti(path.join(SRC, "lib/bookkeeping/decision.ts"));
const LOCK = jiti(path.join(SRC, "lib/toolkitLock.ts"));
const CAT = jiti(path.join(SRC, "lib/categories.ts"));
await test("Business Toolkit + stock tracking now include Music & Entertainment; restaurant, events and 'other' are still excluded; every earlier category is kept", () => {
  assert.ok(DEC.BOOKKEEPING_CATEGORIES.includes("music_entertainment") && DEC.INVENTORY_CATEGORIES.includes("music_entertainment"));
  for (const kept of ["business_ecommerce", "church_ministries", "professional_services", "freelancers_creators", "health_medical"]) assert.ok(DEC.BOOKKEEPING_CATEGORIES.includes(kept), kept);
  for (const out of ["restaurant_food", "events_experiences", "other"]) assert.ok(!DEC.BOOKKEEPING_CATEGORIES.includes(out), `${out} still excluded`);
  assert.deepEqual([...DEC.INVENTORY_CATEGORIES].sort(), ["business_ecommerce", "church_ministries", "music_entertainment"]);
});
await test("access decision: a music OWNER on a Toolkit plan is allowed; a non-owner, a demo, a free plan and a restaurant are refused (server-side rule, not UI)", () => {
  const prof = (category, over = {}) => ({ id: "p1", user_id: "u1", category, categories: [category], is_demo: false, ...over });
  assert.deepEqual(DEC.decideBookkeepingAccess({ userId: "u1", profile: prof("music_entertainment"), planEnabled: true }), { ok: true });
  assert.equal(DEC.decideBookkeepingAccess({ userId: "u2", profile: prof("music_entertainment"), planEnabled: true }).reason, "not_owner");
  assert.equal(DEC.decideBookkeepingAccess({ userId: "u1", profile: prof("music_entertainment", { is_demo: true }), planEnabled: true }).reason, "demo_profile");
  assert.equal(DEC.decideBookkeepingAccess({ userId: "u1", profile: prof("music_entertainment"), planEnabled: false }).reason, "plan_not_enabled");
  assert.equal(DEC.decideBookkeepingAccess({ userId: "u1", profile: prof("restaurant_food"), planEnabled: true }).reason, "category_not_enabled");
  assert.equal(DEC.decideBookkeepingAccess({ userId: null, profile: prof("music_entertainment"), planEnabled: true }).reason, "not_signed_in");
  const l = LOCK.decideToolkitLock({ userId: "u1", profile: prof("music_entertainment"), planEnabled: false });
  assert.equal(l.locked, true); assert.equal(l.unavailable, null); assert.equal(l.inventoryUnavailable, false);
  assert.equal(LOCK.decideToolkitLock({ userId: "u1", profile: prof("events_experiences"), planEnabled: true }).unavailable, "events");
});
await test("/{username}/shop: music artists keep the Shop; an events-only profile is still redirected to /m/; business is unchanged", () => {
  const page = read("src/app/[username]/shop/page.tsx");
  assert.match(page, /const hasOwnStorefrontOnly = \(profile: any\) => profileHasTicketing\(profile\) && !profileHasCategory\(profile, "music_entertainment"\);/);
  assert.match(page, /if \(hasOwnStorefrontOnly\(profile\)\) redirect\(`\/m\/\$\{params\.username\}`\)/);
  assert.ok(!/if \(profileHasTicketing\(profile\)\) redirect/.test(page));
  const own = (p) => CAT.profileHasTicketing(p) && !CAT.profileHasCategory(p, "music_entertainment");
  assert.equal(own({ category: "music_entertainment", categories: [] }), false);
  assert.equal(own({ category: "events_experiences", categories: [] }), true, "events redirect unchanged");
  assert.equal(own({ category: "music_entertainment", categories: ["events_experiences"] }), false, "a profile that is also music keeps the artist shop");
  assert.equal(own({ category: "business_ecommerce", categories: [] }), false);
});
await test("Shop checkout: the music refusal is gone from the app rules; Ringo Protection is still refused for music; a digital product on a music shop is refused; other categories unchanged", async () => {
  const E = jiti(path.join(SRC, "lib/productCheckout/eligibility.ts"));
  const settings = { commerceEnabled: true, commissionRate: 0.05, fapshiEnabled: true };
  const profile = (category) => ({ id: "p1", published: true, is_demo: false, currency: "XAF", category, categories: [category] });
  assert.equal(E.checkProfileEligibility({ settings, profile: profile("music_entertainment") }), null);
  assert.equal(E.checkProfileEligibility({ settings, profile: profile("business_ecommerce") }), null);
  assert.equal(E.checkProfileEligibility({ settings, profile: { ...profile("music_entertainment"), currency: "USD" } }), "commerce_currency_unsupported", "XAF only");
  assert.equal(E.checkProfileEligibility({ settings: { ...settings, fapshiEnabled: false }, profile: profile("music_entertainment") }), "payment_provider_unavailable");
  assert.equal(E.checkProfileEligibility({ settings, profile: { ...profile("music_entertainment"), is_demo: true } }), "profile_unavailable");
  const product = { id: "x", profile_id: "p1", name: "T-shirt", price: 5000, available: true, inventory_count: 5, product_type: "physical" };
  assert.equal(E.checkCommerceEligibility({ settings, profile: profile("music_entertainment"), product, quantity: 2 }), null);
  assert.equal(E.checkCommerceEligibility({ settings, profile: profile("music_entertainment"), product: { ...product, inventory_count: 1 }, quantity: 2 }), "insufficient_stock");
  assert.equal(E.checkCommerceEligibility({ settings, profile: profile("music_entertainment"), product: { ...product, product_type: "digital", digital_file_path: "a/b.mp3" }, quantity: 1 }), "product_unavailable", "songs never sell as a shop download");
  assert.equal(E.checkCommerceEligibility({ settings, profile: profile("business_ecommerce"), product: { ...product, product_type: "digital", digital_file_path: "a/b.pdf" }, quantity: 1 }), null, "digital products on a business shop are unchanged");
  assert.match(read("src/lib/protection/checkoutEligibility.ts"), /music/i, "Ringo Protection keeps its own music refusal");
  const page = read("src/app/[username]/item/[id]/checkout/page.tsx");
  assert.match(page, /protectionSettings\.protectionFeeRate !== null && !isMusic/, "the checkout page never offers Protection to an artist");
  assert.match(read("src/app/api/protection/checkout/route.ts") + read("src/lib/protection/checkoutEligibility.ts"), /music_profile_not_supported|isMusic/i);
});
await test("dashboard Shop section is open to music artists (owner only), staff still excluded by the existing nav rule", () => {
  const auth = read("src/lib/shopAuth.ts");
  assert.ok(!/music_entertainment/.test(auth), "no category exclusion left in shopAuth");
  assert.match(read("src/components/dashboard/DashboardShell.tsx"), /hasShop && !organization\?\.isStaff \? \[\{ href: "\/dashboard\/shop", label: shopName \|\| t\.nav\.shop/);
});

// ------------------------------------------------------------------ 4. the shop name
const SN = jiti(path.join(SRC, "lib/shopName.ts"));
await test("shop name: default 'Merch'; trims and collapses; strips control / bidi / zero-width characters; rejects markup and over-long input; never silently cuts", () => {
  assert.equal(SN.DEFAULT_SHOP_NAME, "Merch"); assert.equal(SN.SHOP_NAME_MAX, 40);
  assert.deepEqual(SN.sanitizeShopName("  Official   Store "), { ok: true, value: "Official Store" });
  for (const blank of ["", "   ", null, undefined, String.fromCharCode(0x200b)]) assert.deepEqual(SN.sanitizeShopName(blank), { ok: true, value: null });
  assert.deepEqual(SN.sanitizeShopName("a" + String.fromCharCode(0) + "b" + String.fromCharCode(0x202e) + "c"), { ok: true, value: "a b c" });
  assert.deepEqual(SN.sanitizeShopName("x".repeat(41)), { ok: false, error: "too_long" });
  assert.deepEqual(SN.sanitizeShopName("x".repeat(40)), { ok: true, value: "x".repeat(40) });
  assert.deepEqual(SN.sanitizeShopName("<script>alert(1)</script>"), { ok: false, error: "invalid" });
  assert.deepEqual(SN.sanitizeShopName(42), { ok: false, error: "invalid" });
  assert.equal(SN.displayShopName({ shop_name: null }), "Merch"); assert.equal(SN.displayShopName({}), "Merch"); assert.equal(SN.displayShopName(null), "Merch");
  assert.equal(SN.displayShopName({ shop_name: "Official Store" }), "Official Store"); assert.equal(SN.displayShopName({ shop_name: "x".repeat(60) }), "Merch", "an over-long stored value falls back instead of rendering");
  assert.equal(SN.displayShopName({ shop_name: "<b>x</b>" }), "Merch");
});
function loadRoute() {
  const code = transform(read("src/app/api/shop/name/route.ts"), { transforms: ["typescript", "imports"] }).code;
  return (supabaseUser, profileRow, updates) => {
    const shims = {
      "@/lib/supabase/server": {
        createClient: () => ({ auth: { getUser: async () => ({ data: { user: supabaseUser } }) }, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: profileRow }) }) }) }) }),
        createAdminClient: () => ({ from: () => ({ update: (p) => ({ eq: (c1, v1) => ({ eq: async (c2, v2) => { updates.push({ p, [c1]: v1, [c2]: v2 }); return { error: null }; } }) }) }) }),
      },
      "@/lib/categories": CAT,
      "@/lib/shopName": SN,
      "next/server": { NextResponse: { json: (body, init) => ({ body, status: init?.status ?? 200 }) } },
    };
    const mod = { exports: {} };
    vm.runInThisContext(`(function(require, module, exports){${code}\n})`)((id) => shims[id] ?? require(id), mod, mod.exports);
    return mod.exports.PATCH;
  };
}
const req = (body) => new Request("http://x/api/shop/name", { method: "PATCH", body: JSON.stringify(body) });
await test("shop name API: signed-in music owner only; the profile comes from the session; validated server-side; writes only that profile's shop_name", async () => {
  const mk = loadRoute();
  const music = { id: "p1", user_id: "u1", category: "music_entertainment", categories: ["music_entertainment"], is_demo: false };
  let updates = [];
  assert.equal((await mk(null, music, updates)(req({ shop_name: "X" }))).status, 401);
  assert.equal((await mk({ id: "u1" }, { ...music, category: "business_ecommerce", categories: ["business_ecommerce"] }, updates)(req({ shop_name: "X" }))).status, 403, "another category cannot use it");
  assert.equal((await mk({ id: "u1" }, { ...music, user_id: "someone-else" }, updates)(req({ shop_name: "X" }))).status, 403, "never another user's profile");
  assert.equal((await mk({ id: "u1" }, { ...music, is_demo: true }, updates)(req({ shop_name: "X" }))).status, 403);
  assert.equal((await mk({ id: "u1" }, music, updates)(req({ nothing: 1 }))).status, 400);
  assert.equal((await mk({ id: "u1" }, music, updates)(req({ shop_name: "x".repeat(41) }))).status, 400);
  assert.equal((await mk({ id: "u1" }, music, updates)(req({ shop_name: "<b>" }))).status, 400);
  assert.equal(updates.length, 0, "nothing was written by any refused request");
  const ok = await mk({ id: "u1" }, music, updates)(req({ shop_name: "  Official  Store " }));
  assert.equal(ok.status, 200); assert.equal(ok.body.shop_name, "Official Store");
  assert.deepEqual(updates, [{ p: { shop_name: "Official Store" }, id: "p1", user_id: "u1" }], "one write, scoped to the owner's own profile, shop_name only");
  updates = []; const cleared = await mk({ id: "u1" }, music, updates)(req({ shop_name: "" }));
  assert.equal(cleared.status, 200); assert.deepEqual(updates[0].p, { shop_name: null }, "blank resets to the default");
});
await test("the shop name is shown consistently: public shop heading and page title, dashboard menu, profile merch heading and the Music Store merch heading; the artist can copy / share the link", () => {
  assert.match(read("src/app/[username]/shop/page.tsx"), /shop_name: profileHasCategory\(profile, "music_entertainment"\) \? displayShopName\(profile\) : null/);
  assert.match(read("src/components/shop/ShopDestination.tsx"), /const label = profile\.shop_name \|\| getCategory/);
  assert.match(read("src/app/dashboard/layout.tsx"), /shopName=\{profileHasCategory\(profile, "music_entertainment"\) \? displayShopName\(profile\) : undefined\}/);
  assert.match(read("src/components/music/profile/MusicArtistView.tsx"), /displayShopName\(profile, ""\)/);
  assert.match(read("src/components/music/MusicStorePage.tsx"), /displayShopName\(profile, t\.music\.storeMerchHeading\)/);
  const card = read("src/components/shop/ShopSettingsCard.tsx");
  assert.match(card, /navigator\.clipboard\.writeText\(url\)/); assert.match(card, /navigator\.share/); assert.match(card, /`\/\$\{username\}\/shop`/);
  assert.match(read("src/app/dashboard/shop/layout.tsx"), /profileHasCategory\(profile, "music_entertainment"\) && <ShopSettingsCard/);
});

// ------------------------------------------------------------------ 5. reporting separation
await test("Toolkit screens tell music artists that song and ticket revenue is tracked separately (EN + FR), only for music owners", async () => {
  const en = jiti(path.join(SRC, "lib/i18n/translations.en.ts")), fr = jiti(path.join(SRC, "lib/i18n/translations.fr.ts"));
  const dict = (m) => (m.translations ?? m.default ?? m);
  for (const [lang, m] of [["en", en], ["fr", fr]]) { const t = dict(m)[lang] ?? dict(m); assert.ok(t.musicRevenueNotice?.title && t.musicRevenueNotice?.body && t.musicRevenueNotice?.link, lang); assert.ok(t.artistShop?.nameLabel && t.artistShop?.copy, lang); }
  for (const f of ["reports", "bookkeeping", "sales", "documents"]) assert.match(read(`src/app/dashboard/${f}/layout.tsx`), /<MusicRevenueNoticeGate \/>/, f);
  const gate = read("src/components/shop/MusicRevenueNoticeGate.tsx");
  assert.match(gate, /profileHasCategory\(profile as any, "music_entertainment"\) \? <MusicRevenueNotice \/> : null/); assert.match(gate, /\.eq\("user_id", user\.id\)/);
  const code = transform(read("src/components/shop/MusicRevenueNotice.tsx"), { transforms: ["typescript", "jsx", "imports"] }).code;
  const T = dict(en)["en"] ?? dict(en);
  const mod = { exports: {} };
  vm.runInThisContext(`(function(require, module, exports, React){${code}\n})`)((id) => ({ "@/components/LanguageProvider": { useLanguage: () => ({ t: T }) }, "next/link": (p) => React.createElement("a", p), "lucide-react": { Info: () => null } })[id] ?? require(id), mod, mod.exports, React);
  const html = renderToStaticMarkup(React.createElement(mod.exports.default));
  assert.match(html, /Song and ticket revenue is tracked separately/); assert.match(html, /Open Music sales/); assert.match(html, /href="\/dashboard\/music"/);
});
await test("music earnings stay separate: no change to commission, payout or earnings code; merchandise keeps commerce_sale_earnings", () => {
  for (const f of ["src/lib/shopPayouts.ts", "src/lib/shopPayoutSettings.ts", "src/lib/musicEarnings.ts", "src/lib/musicPayoutSettings.ts", "src/lib/musicCommission.ts", "src/lib/shopSellerNotifications.ts"]) if (fs.existsSync(path.join(REPO, f))) assert.equal(git(`status --short -- ${f}`).trim(), "", `${f} untouched`);
  assert.ok(!/music_sale_earnings/.test(read("src/lib/shopPayouts.ts").replace(/^\s*\/\/.*$/gm, "")), "shop payouts never read music earnings");
});

console.log(`\nmusicShop: ${passed} passed, ${failures.length} failed`);
if (failures.length) { console.log("\nFAILURES:\n" + failures.map((f) => " - " + f).join("\n")); process.exit(1); }
