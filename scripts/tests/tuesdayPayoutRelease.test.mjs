// Weekly Tuesday payout release (Music, Shop, Protection, Church): src/lib/payouts/tuesday.ts, the readers, the dashboards and supabase/migrations/2027-01-23_tuesday_payout_release.sql,
// run OFFLINE (PGlite scratch PostgreSQL, synthetic data, no Supabase, no network, no Fapshi, no real payment).
//   * Tuesday boundaries in Africa/Douala (UTC+1): Monday 23:59:59 releases one second later, Tuesday 00:00:00 a full week later; leap day and year end; the SQL function and the TypeScript twin agree;
//   * the threshold: matured earnings are Available only at or above the live admin minimum, otherwise Pending / Accumulating and carried forward; nothing is hardcoded; USD (no minimum) is unchanged;
//   * the migration (REAL legacy shop trigger and guard texts, the REAL church schema and guard): the Tuesday trigger runs LAST and overwrites the legacy hold days and any explicit or backdated value;
//     the one-time transition moves only eligible, unclaimed Music / Shop / Protection rows and records their old dates; the pre-existing Church row is NOT touched and the Church guard stays enabled;
//     re-running changes nothing; the rollback restores only untouched rows and never a claimed row or a later earning;
//   * the existing request functions, fees, minimums, Affiliate and Ambassador are not touched; English / French parity.
//   Run:  node scripts/tests/tuesdayPayoutRelease.test.mjs
import fs from "fs";
import path from "path";
import { createHarness, kit, SRC, REPO } from "./ministryApiHarness.mjs";

const BASE = { dailyWords: true, events: true, attendance: true, bible: true, music: true, care: true, testimonies: true, landing: true, groupsPastors: true, customers: true, bibleYear: true, counselling: true, givingLock: true, gifts: true };
const H = await createHarness(BASE);
const { F, jiti } = H;
const { u, prof } = F;
const { check, eq, section, summary } = kit();
console.error = () => {};
console.warn = () => {};

const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8").replace(/\r\n/g, "\n");
const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const stripSql = (t) => t.replace(/^\s*--.*$/gm, "");
const MIG_PATH = "supabase/migrations/2027-01-23_tuesday_payout_release.sql";
const MIG = read(MIG_PATH);
const ROLLBACK = read("supabase/support/2027-01-23_tuesday_payout_release.rollback.sql");
const VERIFY = read("supabase/support/2027-01-23_tuesday_payout_release.verify.sql");
const T = jiti(path.join(SRC, "lib/payouts/tuesday.ts"));

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
section("A. the Tuesday date (TypeScript): ");
{
  const cases = [
    ["2026-12-21T22:59:59Z", "2026-12-21T23:00:00.000Z", "Monday 23:59:59 Douala releases one second later"],
    ["2026-12-21T23:00:00Z", "2026-12-28T23:00:00.000Z", "Tuesday 00:00:00 Douala belongs to the new week: +7 days"],
    ["2026-12-21T23:00:01Z", "2026-12-28T23:00:00.000Z", "one second into Tuesday: +7 days"],
    ["2026-12-19T17:29:00Z", "2026-12-21T23:00:00.000Z", "a Saturday"],
    ["2026-12-20T12:00:00Z", "2026-12-21T23:00:00.000Z", "a Sunday"],
    ["2026-12-22T10:00:00Z", "2026-12-28T23:00:00.000Z", "Tuesday midday"],
    ["2026-12-23T00:00:00Z", "2026-12-28T23:00:00.000Z", "Wednesday 01:00 Douala"],
    ["2026-12-31T12:00:00Z", "2027-01-04T23:00:00.000Z", "across the year end"],
    ["2027-12-27T12:00:00Z", "2027-12-27T23:00:00.000Z", "Monday midday 2027"],
    ["2028-02-28T12:00:00Z", "2028-02-28T23:00:00.000Z", "the day before a leap day: the release is Tuesday 29 February 00:00 Douala"],
  ];
  for (const [from, want, why] of cases) eq(`${from} -> ${want} (${why})`, T.nextPayoutTuesday(from).toISOString(), want);
  eq("a Date, a number and an ISO string agree", [T.nextPayoutTuesday(new Date("2026-12-19T17:29:00Z")).toISOString(), T.nextPayoutTuesday(Date.parse("2026-12-19T17:29:00Z")).toISOString()], ["2026-12-21T23:00:00.000Z", "2026-12-21T23:00:00.000Z"]);
  let threw = false;
  try { T.nextPayoutTuesday("not a date"); } catch { threw = true; }
  check("an invalid date throws instead of returning a wrong release", threw);
  // property: strictly after, at most 7 days ahead, always Tuesday 00:00 in Douala, and the earliest such instant
  let bad = 0, n = 0;
  for (let t = Date.parse("2026-01-01T00:00:00Z"); t < Date.parse("2027-03-01T00:00:00Z"); t += 5 * 3600_000 + 37 * 60_000) {
    const d = T.nextPayoutTuesday(t).getTime(), local = new Date(d + 3600_000);
    n++;
    if (!(d > t && d - t <= 7 * 86400_000 && local.getUTCDay() === 2 && local.getUTCHours() === 0 && local.getUTCMinutes() === 0 && local.getUTCSeconds() === 0 && d - 7 * 86400_000 <= t)) bad++;
  }
  check(`${n} instants over 14 months: always strictly after, within 7 days, a Tuesday 00:00 in Douala, and the earliest such`, bad === 0 && n > 1500, `${bad} bad of ${n}`);
  const plain = (s) => s.replace(/,/g, ""); // some ICU versions put a comma after the weekday
  eq("the release date is shown in Douala time (not the viewer's), in English", plain(T.formatReleaseDate("2026-12-21T23:00:00.000Z", "en")), "Tuesday 22 December 2026");
  eq("...and in French", plain(T.formatReleaseDate("2026-12-21T23:00:00.000Z", "fr")), "mardi 22 décembre 2026");
  eq("23:00 UTC Monday is already Tuesday in Douala, and 22:59 UTC is still Monday", [plain(T.formatReleaseDate("2026-12-21T22:59:00.000Z", "en")), plain(T.formatReleaseDate("2026-12-21T23:00:00.000Z", "en"))], ["Monday 21 December 2026", "Tuesday 22 December 2026"]);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
section("B. the minimum threshold (pure): ");
{
  const R = T.releasableBalance;
  eq("below the minimum: Pending / Accumulating, nothing Available", R(4999, 5000), { available: 0, accumulating: 4999 });
  eq("exactly the minimum: Available", R(5000, 5000), { available: 5000, accumulating: 0 });
  eq("above the minimum: Available", R(5000.01, 5000), { available: 5000.01, accumulating: 0 });
  eq("nothing matured: nothing", R(0, 5000), { available: 0, accumulating: 0 });
  eq("a negative or NaN total is nothing", [R(-5, 500), R(NaN, 500)], [{ available: 0, accumulating: 0 }, { available: 0, accumulating: 0 }]);
  eq("no configured minimum (null / undefined / 0): Available, as the database does for USD", [R(5, null), R(5, undefined), R(5, 0)], [{ available: 5, accumulating: 0 }, { available: 5, accumulating: 0 }, { available: 5, accumulating: 0 }]);
  eq("cent rounding cannot flip the result (0.1 + 0.2 style sums)", R(0.1 + 0.2, 0.3), { available: 0.1 + 0.2, accumulating: 0 });
  eq("accumulation across Tuesdays: 475 then 475 + 4750 against 5000", [R(475, 5000), R(475 + 4750, 5000)], [{ available: 0, accumulating: 475 }, { available: 5225, accumulating: 0 }]);
  eq("the minimum is read per call, never baked in: the same total flips when the minimum changes", [R(5225, 5000).available, R(5225, 10000).available], [5225, 0]);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
section("C. the migration, the support scripts and the code (static): ");
{
  const sql = stripSql(MIG);
  check("exactly one target literal, Tuesday 22 December 2026 00:00 Africa/Douala (+01)", MIG.split("2026-12-22 00:00:00+01").length === 2);
  check("the transition is a no-op once the target has passed", /if now\(\) >= v_target then/.test(sql));
  check("the transition is ONE-TIME: skipped when the backup table already holds rows", /if exists \(select 1 from public\.payout_tuesday_transition_backup\) then/.test(sql));
  check("one transaction", /^begin;/m.test(sql) && /^commit;/m.test(sql));
  check("the Tuesday trigger uses the database clock only (now()), never new.created_at or a caller value", /new\.available_at := public\.next_payout_tuesday\(now\(\)\)/.test(sql) && !/new\.created_at/.test(sql));
  check("the trigger names start with zz_ so they fire last", ["music_sale_earnings", "commerce_sale_earnings", "church_gift_earnings"].every((t) => new RegExp(`create trigger ${t}_zz_tuesday_available_at_trg before insert on public\\.${t}\\b`).test(sql)));
  check("the three triggers are INSERT-only (nothing fires on update)", !/before (insert or update|update)/i.test(sql));
  check("no existing guard is disabled, dropped, replaced or bypassed", !/\bdisable\s+trigger\b/i.test(sql) && !/session_replication_role/i.test(sql) && !/drop\s+trigger\s+if\s+exists\s+(?!(music_sale_earnings|commerce_sale_earnings|church_gift_earnings)_zz_)/i.test(sql) && !/create (or replace )?function[^;]*(guard|request_)/i.test(sql));
  check("the existing payout request functions are not redefined", !/create (or replace )?function\s+(public\.)?request_(music|commerce|church|affiliate)_payout/i.test(sql) && !/create (or replace )?function[^;]*ambassador/i.test(sql));
  check("Church is never updated by the transition", !/update\s+public\.church_gift_earnings/i.test(sql) && !/update\s+church_gift_earnings/i.test(sql));
  check("the one-time Church exception is documented in the migration header", /DOCUMENTED ONE-TIME EXCEPTION - CHURCH/.test(MIG) && /475 XAF/.test(MIG) && /deliberately left exactly as it is/.test(MIG));
  check("Affiliate and Ambassador are not mentioned by any statement", !/affiliate_commissions|ambassador_/i.test(sql));
  check("nothing destructive (no delete, truncate, drop table / column, no alter of existing columns)", !/\b(delete\s+from|truncate|drop\s+table|drop\s+column|alter\s+column)\b/i.test(sql) && !/alter table public\.(music_sale_earnings|commerce_sale_earnings|church_gift_earnings|platform_settings)/i.test(sql));
  check("every moved row is backed up first, in the same statement, with ON CONFLICT DO NOTHING", (sql.match(/insert into public\.payout_tuesday_transition_backup/g) || []).length === 2 && (sql.match(/on conflict \(lane, earning_id\) do nothing/g) || []).length === 2);
  check("eligibility: Music (paid, not cancelled / refunded, unclaimed)", /o\.payment_status = 'paid' and o\.status not in \('cancelled', 'refunded'\)/.test(sql) && /e\.status = 'pending' and e\.payout_id is null/.test(sql));
  check("eligibility: Shop (payment succeeded, order paid / fulfilled) and Protection (released, no open dispute), unclaimed", /cp\.status = 'succeeded'/.test(sql) && /po\.status in \('paid', 'fulfilled'\)/.test(sql) && /pt\.status = 'released'/.test(sql) && /d\.status = 'open'/.test(sql) && /e\.status = 'recorded' and e\.payout_id is null/.test(sql));
  check("the legacy hold-days columns are only COMMENTED (labelled legacy), never dropped or changed", (sql.match(/comment on column public\.platform_settings\.(music|commerce|church)_payout_hold_days is 'LEGACY \/ INACTIVE/g) || []).length === 3);
  check("the rollback only restores untouched, unclaimed rows and drops nothing else", /e\.available_at = b\.new_available_at and e\.payout_id is null and e\.status = 'pending'/.test(ROLLBACK) && /e\.available_at = b\.new_available_at and e\.payout_id is null and e\.status = 'recorded'/.test(ROLLBACK) && !/church_gift_earnings_guard/.test(stripSql(ROLLBACK)) && !/^\s*drop table/im.test(stripSql(ROLLBACK)));
  check("the verify script is READ-ONLY", !/^\s*(insert|update|delete|drop|alter|create|grant|revoke|truncate)\b/im.test(stripSql(VERIFY)));

  const music = read("src/lib/musicEarnings.ts"), shop = read("src/lib/shopPayouts.ts"), handlers = read("src/lib/church/giving/gifts/handlers.ts"), minimum = read("src/lib/church/giving/gifts/payoutMinimum.ts");
  check("Music: the threshold uses the live setting for XAF and none for any other currency (USD unchanged)", /releasableBalance\(totals\.available, currency === "XAF" \? settings\.musicMinPayoutXaf : null\)/.test(music));
  check("Shop / Protection: the threshold uses the live commerce minimum", /releasableBalance\(totals\.available, settings\.commerceMinPayoutXaf\)/.test(shop));
  check("Church: the threshold uses the live Church minimum, read from platform_settings", /releasableBalance\(matured, minimum\)/.test(handlers) && /church_min_payout_xaf/.test(minimum) && /readChurchPayoutMinimum\(\)/.test(handlers));
  check("no minimum amount is hardcoded in the new payout code", [strip(music).match(/releasableBalance\([^)]*\)/g), strip(shop).match(/releasableBalance\([^)]*\)/g), strip(handlers).match(/releasableBalance\([^)]*\)/g)].flat().every((c) => c && !/\b\d{3,}\b/.test(c)) && !/\b(5000|10000)\b/.test(strip(minimum)));
  check("the church minimum reader fails safe (a failed read means no threshold, never an error)", /catch \{\s*return null;/.test(minimum));
  const untouched = ["src/lib/affiliate.ts", "src/lib/affiliateSettings.ts", "src/components/dashboard/AffiliateView.tsx", "src/components/dashboard/AmbassadorPayoutPanel.tsx", "src/lib/ambassador/settings.ts", "src/lib/ambassador/admin.ts"].filter((f) => fs.existsSync(path.join(REPO, f)));
  check("Affiliate and Ambassador code is not wired to the Tuesday schedule", untouched.length >= 5 && untouched.every((f) => !/tuesday|nextPayoutTuesday|releasableBalance/i.test(read(f))), untouched.join());
  check("the Ringo AI knowledge no longer promises a hold period for these lanes and says Tuesday", !/commerce_payout_hold_days/.test(strip(read("src/lib/ai/knowledge/modules/commerce.ts"))) && /every Tuesday at 00:00/.test(read("src/lib/ai/knowledge/modules/commerce.ts")) && /every Tuesday at 00:00/.test(read("src/lib/ai/knowledge/modules/music.ts")) && /every Tuesday at 00:00/.test(read("src/lib/ai/knowledge/modules/payments.ts")) && /every Tuesday at 00:00/.test(read("src/lib/ai/knowledge/modules/churchMinistries.ts")));
  const admin = read("src/components/admin/AdminPriceControlsView.tsx");
  check("the admin hold-days fields are labelled LEGACY / INACTIVE for Music and Shop, and Affiliate's is not", (admin.match(/LEGACY \/ INACTIVE/g) || []).length === 2 && /label: "Hold period before payable",\s*value: affiliate\.affiliateHoldDays/.test(admin));
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
section("D. English / French: ");
{
  const { translations } = jiti(path.join(SRC, "lib/i18n/translations.ts"));
  const en = translations.en, fr = translations.fr;
  const shape = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, typeof o[k]]));
  const blocks = [["music", (t) => t.music], ["shop payout", (t) => t.shopOrders.earnings.payout], ["church payouts", (t) => t.churchExpansion.gifts.payouts]];
  for (const [name, pick] of blocks) check(`${name}: English and French define exactly the same keys`, shape(pick(en)) === shape(pick(fr)), name);
  const EXPLAINER_EN = "Eligible earnings are released to your Available Balance every Tuesday. Once released, you can request a withdrawal.";
  const EXPLAINER_FR = "Les revenus éligibles sont transférés vers votre solde disponible chaque mardi. Une fois disponibles, vous pouvez demander un retrait.";
  eq("music explainer, English and French (the approved wording)", [en.music.earningsTuesdayExplainer, fr.music.earningsTuesdayExplainer], [EXPLAINER_EN, EXPLAINER_FR]);
  eq("shop explainer, English and French", [en.shopOrders.earnings.payout.tuesdayExplainer, fr.shopOrders.earnings.payout.tuesdayExplainer], [EXPLAINER_EN, EXPLAINER_FR]);
  eq("church explainer, English and French", [en.churchExpansion.gifts.payouts.explainer, fr.churchExpansion.gifts.payouts.explainer], [EXPLAINER_EN, EXPLAINER_FR]);
  const fns = [[en.music.earningsNextRelease, fr.music.earningsNextRelease], [en.music.earningsAccumulatingNote, fr.music.earningsAccumulatingNote], [en.music.earningsSubtitleTuesday, fr.music.earningsSubtitleTuesday], [en.shopOrders.earnings.payout.nextRelease, fr.shopOrders.earnings.payout.nextRelease], [en.shopOrders.earnings.payout.accumulatingNote, fr.shopOrders.earnings.payout.accumulatingNote], [en.shopOrders.earnings.payout.minPayoutNoteTuesday, fr.shopOrders.earnings.payout.minPayoutNoteTuesday], [en.churchExpansion.gifts.payouts.nextRelease, fr.churchExpansion.gifts.payouts.nextRelease], [en.churchExpansion.gifts.payouts.accumulatingNote, fr.churchExpansion.gifts.payouts.accumulatingNote]];
  check("every new template string renders its argument in both languages", fns.every(([a, b]) => typeof a === "function" && typeof b === "function" && a("X-ARG").includes("X-ARG") && b("X-ARG").includes("X-ARG") && a("X-ARG") !== b("X-ARG")));
  eq("the Pending / Accumulating label exists in both languages and differs", [en.music.earningsStatPendingAccumulating, fr.music.earningsStatPendingAccumulating], ["Pending / Accumulating", "En attente / Cumul"]);
  check("the old keys are still there (purely additive)", typeof en.music.earningsSubtitle === "function" && typeof fr.music.earningsSubtitle === "function" && typeof en.churchExpansion.gifts.payouts.held === "string");
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
section("E. the readers with a fake database: ");
{
  const fake = (tables) => {
    const builder = (rows) => {
      const b = { select: () => b, eq: () => b, order: () => b, limit: () => b, single: async () => ({ data: rows[0] ?? null }), maybeSingle: async () => ({ data: rows[0] ?? null }), then: (res, rej) => Promise.resolve({ data: rows }).then(res, rej) };
      return b;
    };
    return { auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) }, from: (t) => builder(tables[t] ?? []) };
  };
  const past = new Date(Date.now() - 86400_000).toISOString(), soon = new Date(Date.now() + 3 * 86400_000).toISOString();
  const row = (id, amount, currency, status, at, key) => ({ id, gross_amount: amount, [key]: amount, commission_rate: 0.1, currency, status, available_at: at, created_at: past });
  const MUSIC = jiti(path.join(SRC, "lib/musicEarnings.ts"));
  const SHOP = jiti(path.join(SRC, "lib/shopPayouts.ts"));
  const run = async (fn, tables, settings) => { globalThis.__churchSession = fake(tables); globalThis.__adminFactory = () => fake({ platform_settings: [settings] }); return fn(); };
  const mset = (min) => ({ music_commission_rate: 0.1, music_payout_hold_days: 10, music_min_payout_xaf: min });
  const users = [{ affiliate_payout_method: "mobile_money", affiliate_payout_details: {} }];

  let o = await run(MUSIC.getMyMusicEarningsOverview, { users, music_sale_earnings: [row("1", 4000, "XAF", "pending", past, "artist_amount"), row("2", 900, "XAF", "pending", soon, "artist_amount"), row("3", 5, "USD", "pending", past, "artist_amount")] }, mset(10000));
  eq("Music XAF 4000 matured against a 10000 minimum: Pending / Accumulating, not Available", [o.totalsByCurrency.XAF.available, o.totalsByCurrency.XAF.accumulating, o.totalsByCurrency.XAF.pending], [0, 4000, 4900]);
  eq("Music USD is unchanged: no configured minimum, so the matured 5 USD is Available", [o.totalsByCurrency.USD.available, o.totalsByCurrency.USD.accumulating], [5, 0]);
  eq("the next release is the next Tuesday 00:00 Douala", o.nextReleaseAt, T.nextPayoutTuesday(Date.now()).toISOString());
  o = await run(MUSIC.getMyMusicEarningsOverview, { users, music_sale_earnings: [row("1", 4000, "XAF", "pending", past, "artist_amount"), row("4", 7000, "XAF", "pending", past, "artist_amount"), row("2", 900, "XAF", "pending", soon, "artist_amount")] }, mset(10000));
  eq("Music: the accumulated 11000 reaches the minimum: Available; the not-yet-released 900 stays Pending", [o.totalsByCurrency.XAF.available, o.totalsByCurrency.XAF.accumulating, o.totalsByCurrency.XAF.pending], [11000, 0, 900]);
  o = await run(MUSIC.getMyMusicEarningsOverview, { users, music_sale_earnings: [row("1", 4000, "XAF", "pending", past, "artist_amount")] }, mset(3000));
  eq("Music: the admin lowers the minimum to 3000 and the same 4000 is Available at once (live setting)", o.totalsByCurrency.XAF.available, 4000);
  o = await run(MUSIC.getMyMusicEarningsOverview, { users, music_sale_earnings: [row("1", 4000, "XAF", "requested", past, "artist_amount"), row("2", 800, "XAF", "paid", past, "artist_amount"), row("3", 100, "XAF", "reversed", past, "artist_amount")] }, mset(10000));
  eq("Music: requested, paid and reversed rows are never counted as matured or accumulating", [o.totalsByCurrency.XAF.available, o.totalsByCurrency.XAF.accumulating, o.totalsByCurrency.XAF.requested, o.totalsByCurrency.XAF.paid], [0, 0, 4000, 800]);

  const sset = (min) => ({ commerce_payout_hold_days: 0, commerce_min_payout_xaf: min });
  let s = await run(SHOP.getMyShopPayoutOverview, { users, commerce_sale_earnings: [row("1", 185, "XAF", "recorded", past, "net_amount")] }, sset(500));
  eq("Shop: 185 matured against a 500 minimum is Pending / Accumulating", [s.totals.available, s.totals.accumulating, s.totals.pending], [0, 185, 185]);
  s = await run(SHOP.getMyShopPayoutOverview, { users, commerce_sale_earnings: [row("1", 185, "XAF", "recorded", past, "net_amount"), row("2", 600, "XAF", "recorded", past, "net_amount"), row("3", 70, "XAF", "recorded", soon, "net_amount")] }, sset(500));
  eq("Shop: 185 + 600 accumulated reaches 500: Available 785; the unreleased 70 stays Pending", [s.totals.available, s.totals.accumulating, s.totals.pending], [785, 0, 70]);
  eq("Shop: the next release is the next Tuesday", s.nextReleaseAt, T.nextPayoutTuesday(Date.now()).toISOString());
  globalThis.__churchSession = undefined;
  globalThis.__adminFactory = null;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
section("F. the database: ");
{
  const TARGET = "2026-12-22 00:00:00+01";
  const MIG_TEST = MIG.replace(TARGET, "2099-12-22 00:00:00+01"); // only the constant: the test must not depend on today's date
  check("the test copy differs from the real migration in the target constant only", MIG_TEST !== MIG && MIG_TEST.replace("2099-12-22 00:00:00+01", TARGET) === MIG);
  const rows = async (s) => (await H.db.query(s)).rows;
  const one = async (s) => (await rows(s))[0];

  const EXTRA = `
    update public.users set affiliate_payout_method = 'mobile_money', affiliate_payout_details = '{"phone":"670000000"}'::jsonb where id = '${u.owner1}';
    update public.profiles set username = 'grace-church', name = 'Grace Church' where id = '${prof.c1}';`;
  await H.fresh(EXTRA);
  await H.db.exec(F.OPEN_SQL);
  await F.svc(H.db, `update public.platform_settings set church_giving_pilot_profiles = array['${prof.c1}','${prof.c2}']::uuid[]`);
  await F.svc(H.db, `insert into public.church_features (profile_id, giving) values ('${prof.c1}', true), ('${prof.c2}', true)`);

  // The Music / Shop / Protection tables are not part of the church harness: minimal stand-ins with the REAL legacy triggers (copied from the real migrations) and the real column names the migration reads.
  const shopMig = read("supabase/migrations/2026-11-05_shop_payouts.sql"), foundation = read("supabase/migrations/2026-11-02_product_checkout_foundation.sql");
  const legacyAvail = shopMig.match(/create or replace function commerce_sale_earnings_set_available_at\(\)[\s\S]*?end \$\$;\s*drop trigger if exists commerce_sale_earnings_set_available_at_trg[^;]*;\s*create trigger commerce_sale_earnings_set_available_at_trg[^;]*;/)?.[0];
  const legacyGuard = foundation.match(/create or replace function commerce_sale_earnings_guard\(\)[\s\S]*?end \$\$;\s*drop trigger if exists commerce_sale_earnings_guard_trg[^;]*;\s*create trigger commerce_sale_earnings_guard_trg[^;]*;/)?.[0];
  check("the REAL legacy shop trigger and guard texts were found in the real migrations", !!legacyAvail && !!legacyGuard);
  await H.db.exec(`
    alter table public.platform_settings add column if not exists music_payout_hold_days int not null default 10;
    alter table public.platform_settings add column if not exists commerce_payout_hold_days int not null default 3;
    create table public.music_orders (id uuid primary key, payment_status text not null default 'unpaid', status text not null default 'pending');
    create table public.music_payouts (id uuid primary key);
    create table public.music_sale_earnings (id uuid primary key default gen_random_uuid(), artist_user_id uuid not null, order_id uuid not null unique references public.music_orders(id), artist_amount numeric(10,2) not null,
      currency text not null default 'XAF', status text not null default 'pending' check (status in ('pending','requested','paid','reversed')), available_at timestamptz not null, payout_id uuid references public.music_payouts(id), created_at timestamptz not null default now());
    create table public.product_orders (id uuid primary key, status text not null);
    create table public.customer_payments (id uuid primary key, status text not null);
    create table public.protection_transactions (id uuid primary key, status text not null);
    create table public.protection_disputes (id uuid primary key default gen_random_uuid(), protection_transaction_id uuid not null unique references public.protection_transactions(id), status text not null default 'open');
    create table public.commerce_payouts (id uuid primary key);
    create table public.commerce_sale_earnings (id uuid primary key default gen_random_uuid(), order_id uuid, payment_id uuid, profile_id uuid, protection_transaction_id uuid, creator_user_id uuid not null,
      gross_amount numeric(12,2) not null default 0, commission_rate numeric(5,4) not null default 0, platform_fee numeric(12,2) not null default 0, net_amount numeric(12,2) not null, currency text not null default 'XAF',
      status text not null default 'recorded' check (status in ('recorded','requested','paid','reversed')), available_at timestamptz, payout_id uuid references public.commerce_payouts(id), created_at timestamptz not null default now());
    ${legacyGuard}
    ${legacyAvail}`);
  const D = (days) => `now() + interval '${days} days'`;
  const [mo, po, cp, pt] = [(n) => F.id("a", n), (n) => F.id("d", n), (n) => F.id("e", n), (n) => F.id("f", n)];
  // Music: orders and earnings (old dates deliberately different: 2 days, 9 days, ...)
  const MUSIC_ROWS = [
    // [n, payment_status, status, earning status, old days, claimed?]
    [1, "paid", "pending", "pending", 2], [2, "paid", "completed", "pending", 9], [3, "paid", "refunded", "pending", 1], [4, "paid", "cancelled", "pending", 1],
    [5, "unpaid", "pending", "pending", 1], [6, "paid", "completed", "requested", 1, true], [7, "paid", "completed", "reversed", 1], [8, "paid", "completed", "paid", 1, true],
  ];
  await H.db.exec(`insert into public.music_payouts (id) values ('${mo(900)}')`);
  for (const [n, ps, st, es, days, claimed] of MUSIC_ROWS) {
    await H.db.exec(`insert into public.music_orders (id, payment_status, status) values ('${mo(n)}','${ps}','${st}');
      insert into public.music_sale_earnings (id, artist_user_id, order_id, artist_amount, status, available_at, payout_id) values ('${mo(100 + n)}','${u.owner1}','${mo(n)}',1000,'${es}', ${D(days)}, ${claimed ? `'${mo(900)}'` : "null"})`);
  }
  // Shop (payment_id not null) and Protection (protection_transaction_id not null)
  const SHOP_ROWS = [
    [1, "paid", "succeeded", "recorded", 1], [2, "fulfilled", "succeeded", "recorded", 6], [3, "paid", "failed", "recorded", 1], [4, "refunded", "succeeded", "recorded", 1],
    [5, "payment_review", "succeeded", "recorded", 1], [6, "paid", "succeeded", "reversed", 1], [7, "paid", "succeeded", "requested", 1, true],
  ];
  await H.db.exec(`insert into public.commerce_payouts (id) values ('${po(900)}')`);
  for (const [n, os, ps, es, days, claimed] of SHOP_ROWS) {
    await H.db.exec(`insert into public.product_orders (id, status) values ('${po(n)}','${os}'); insert into public.customer_payments (id, status) values ('${cp(n)}','${ps}');
      insert into public.commerce_sale_earnings (id, order_id, payment_id, creator_user_id, net_amount, status, available_at, payout_id) values ('${po(100 + n)}','${po(n)}','${cp(n)}','${u.owner1}',700,'${es}', ${D(days)}, ${claimed ? `'${po(900)}'` : "null"})`);
  }
  const PROT_ROWS = [[1, "released", null, 1], [2, "released", "open", 1], [3, "refunded", null, 1], [4, "released", "resolved_release", 5], [5, "disputed", null, 1]];
  for (const [n, ts, dispute, days] of PROT_ROWS) {
    await H.db.exec(`insert into public.protection_transactions (id, status) values ('${pt(n)}','${ts}');
      ${dispute ? `insert into public.protection_disputes (protection_transaction_id, status) values ('${pt(n)}','${dispute}');` : ""}
      insert into public.commerce_sale_earnings (id, protection_transaction_id, creator_user_id, net_amount, status, available_at) values ('${pt(100 + n)}','${pt(n)}','${u.owner1}',2000,'recorded', ${D(days)})`);
  }

  // Church: a real fund, gift and earning made BEFORE the migration (the 475 XAF row of production: a 500 XAF gift, 5% commission)
  let seq = 0;
  const gift = async (fund, amount) => {
    const id = F.id("5", 700 + ++seq);
    await F.svc(H.db, `insert into public.church_gifts (id, profile_id, fund_id, fund_kind, amount_xaf, is_anonymous, donor_name, donor_contact, donor_email, payer_phone, payer_medium, external_id, access_token_hash, expires_at)
      values ('${id}','${prof.c1}','${fund}','giving',${amount},false,'Donor',null,null,'670000001','mobile money','pp-${id}','hash-${id}', now() + interval '15 minutes')`);
    const r = (await F.svcQuery(H.db, `select public.church_settle_gift('${id}', null) as r`))[0].r;
    return { id, r };
  };
  const fundId = F.id("4", 700);
  await F.svc(H.db, `insert into public.church_giving_funds (id, profile_id, kind, title_en, title_fr, is_published) values ('${fundId}','${prof.c1}','giving','Building fund','Fonds de construction',true)`);
  await F.svc(H.db, `update public.church_giving_funds set status = 'open' where id = '${fundId}'`);
  const g1 = await gift(fundId, 500);
  const churchEarning = async (id) => (await F.svcQuery(H.db, `select net_amount::int as net, available_at, status from public.church_gift_earnings where gift_id = '${id}'`))[0];
  const c1Before = await churchEarning(g1.id);
  check("before the migration the Church earning is 475 XAF with the legacy hold (about 3 days)", c1Before.net === 475 && c1Before.status === "recorded" && Math.abs(new Date(c1Before.available_at) - (Date.now() + 3 * 86400_000)) < 120_000, JSON.stringify(c1Before));
  const before = Object.fromEntries((await rows(`select 'm'||id::text k, available_at from public.music_sale_earnings union all select 'c'||id::text, available_at from public.commerce_sale_earnings`)).map((r) => [r.k, new Date(r.available_at).toISOString()]));

  // ---- apply the migration (test target) ----
  await H.db.exec(MIG_TEST);
  const after = Object.fromEntries((await rows(`select 'm'||id::text k, available_at from public.music_sale_earnings union all select 'c'||id::text, available_at from public.commerce_sale_earnings`)).map((r) => [r.k, new Date(r.available_at).toISOString()]));
  const T99 = new Date("2099-12-22T00:00:00+01:00").toISOString();
  const key = (k) => after[k];
  const moved = ["m" + mo(101), "m" + mo(102), "c" + po(101), "c" + po(102), "c" + pt(101), "c" + pt(104)];
  const skipped = [...[3, 4, 5, 6, 7, 8].map((n) => "m" + mo(100 + n)), ...[3, 4, 5, 6, 7].map((n) => "c" + po(100 + n)), "c" + pt(102), "c" + pt(103), "c" + pt(105)];
  check("every ELIGIBLE Music / Shop / Protection row is on the target instant", moved.every((k) => key(k) === T99), moved.map((k) => key(k)).join());
  eq("Music: both the row that was 2 days out and the one that was 9 days out moved", [after["m" + mo(101)], after["m" + mo(102)]], [T99, T99]);
  check("Protection: a released transaction without a dispute and one with a RESOLVED dispute moved", key("c" + pt(101)) === T99 && key("c" + pt(104)) === T99);
  check("every INELIGIBLE row kept its exact old date (refunded, cancelled, unpaid, failed payment, payment review, dispute open, refunded or disputed transaction, reversed, claimed, paid)", skipped.every((k) => after[k] === before[k]), skipped.filter((k) => after[k] !== before[k]).join());
  const backup = await rows(`select lane, earning_id::text id, old_available_at, new_available_at from public.payout_tuesday_transition_backup order by lane, earning_id`);
  eq("the backup holds exactly the moved rows: 2 Music, 4 Shop / Protection", [backup.filter((b) => b.lane === "music").length, backup.filter((b) => b.lane === "commerce").length], [2, 4]);
  check("the backup stores each row's ORIGINAL date", backup.every((b) => new Date(b.old_available_at).toISOString() === before[(b.lane === "music" ? "m" : "c") + b.id]));
  const c1After = await churchEarning(g1.id);
  eq("the pre-existing Church earning is NOT touched: same date, same amount", [new Date(c1After.available_at).toISOString(), c1After.net], [new Date(c1Before.available_at).toISOString(), 475]);
  const guard = await rows(`select tgenabled from pg_trigger where tgname = 'church_gift_earnings_guard_trg' and not tgisinternal`);
  eq("the Church guard still exists and is ENABLED", guard.map((g) => g.tgenabled), ["O"]);
  const guardErr = await F.svcErr(H.db, `update public.church_gift_earnings set available_at = now() + interval '1 day' where gift_id = '${g1.id}'`);
  check("...and still refuses a change of available_at", guardErr && guardErr.code === "42501", JSON.stringify(guardErr));

  // ---- the Tuesday trigger on every ledger ----
  const nextTue = T.nextPayoutTuesday(Date.now()).toISOString();
  const trig = await rows(`select c.relname as t, array_agg(t.tgname order by t.tgname collate "C") as names from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where not t.tgisinternal and (t.tgtype & 2) = 2 and (t.tgtype & 4) = 4 and (t.tgtype & 1) = 1 and c.relname in ('music_sale_earnings','commerce_sale_earnings','church_gift_earnings') group by c.relname`);
  const last = Object.fromEntries(trig.map((r) => [r.t, r.names[r.names.length - 1]]));
  eq("the Tuesday trigger fires LAST on every covered ledger (after the legacy hold-days triggers and the church guard)", ["music_sale_earnings", "commerce_sale_earnings", "church_gift_earnings"].map((t) => last[t]), ["music_sale_earnings_zz_tuesday_available_at_trg", "commerce_sale_earnings_zz_tuesday_available_at_trg", "church_gift_earnings_zz_tuesday_available_at_trg"]);
  eq("...and the legacy insert triggers it overrides are really there (shop hold-days trigger, church guard)", [(trig.find((r) => r.t === "commerce_sale_earnings").names.includes("commerce_sale_earnings_set_available_at_trg")), (trig.find((r) => r.t === "church_gift_earnings").names.includes("church_gift_earnings_guard_trg"))], [true, true]);
  await H.db.exec(`insert into public.music_orders (id, payment_status, status) values ('${mo(50)}','paid','completed'), ('${mo(51)}','paid','completed')`);
  await H.db.exec(`insert into public.music_sale_earnings (id, artist_user_id, order_id, artist_amount, available_at) values ('${mo(150)}','${u.owner1}','${mo(50)}',1000, now() + interval '10 days')`);
  await H.db.exec(`insert into public.music_sale_earnings (id, artist_user_id, order_id, artist_amount, available_at, created_at) values ('${mo(151)}','${u.owner1}','${mo(51)}',1000, '2020-01-01', '2020-01-01')`);
  eq("Music: the app's explicit +10 day hold is overwritten by the next Tuesday", new Date((await one(`select available_at from public.music_sale_earnings where id = '${mo(150)}'`)).available_at).toISOString(), nextTue);
  eq("Music: a BACKDATED available_at and created_at cannot bypass the schedule (the database clock decides)", new Date((await one(`select available_at from public.music_sale_earnings where id = '${mo(151)}'`)).available_at).toISOString(), nextTue);
  await H.db.exec(`insert into public.product_orders (id, status) values ('${po(50)}','paid'); insert into public.customer_payments (id, status) values ('${cp(50)}','succeeded');
    insert into public.commerce_sale_earnings (id, order_id, payment_id, creator_user_id, net_amount) values ('${po(150)}','${po(50)}','${cp(50)}','${u.owner1}',700);
    insert into public.commerce_sale_earnings (id, protection_transaction_id, creator_user_id, net_amount, available_at, created_at) values ('${pt(150)}','${pt(1)}','${u.owner1}',900, null, '2020-01-01')`);
  eq("Shop: the legacy +3 day hold trigger runs first and the Tuesday trigger overwrites it", new Date((await one(`select available_at from public.commerce_sale_earnings where id = '${po(150)}'`)).available_at).toISOString(), nextTue);
  eq("Protection (same ledger, backdated created_at): next Tuesday", new Date((await one(`select available_at from public.commerce_sale_earnings where id = '${pt(150)}'`)).available_at).toISOString(), nextTue);
  const g2 = await gift(fundId, 5000);
  eq("Church: a NEW earning gets the next Tuesday, not the 3 day hold", [g2.r.status, new Date((await churchEarning(g2.id)).available_at).toISOString()], ["succeeded", nextTue]);

  // ---- SQL and TypeScript agree ----
  const probes = [];
  for (let t = Date.parse("2026-12-14T00:00:00Z"); t < Date.parse("2027-01-12T00:00:00Z"); t += 3 * 3600_000 + 11 * 60_000) probes.push(new Date(t).toISOString());
  for (const e of ["2026-12-21T22:59:59Z", "2026-12-21T23:00:00Z", "2026-12-21T23:00:01Z", "2028-02-28T12:00:00Z"]) probes.push(e);
  const sqlRes = await rows(`select p, public.next_payout_tuesday(p::timestamptz) as r from unnest(array[${probes.map((p) => `'${p}'`).join(",")}]) as p`);
  check(`SQL next_payout_tuesday() and the TypeScript twin agree on ${probes.length} instants, including the boundaries`, sqlRes.length === probes.length && sqlRes.every((r) => new Date(r.r).toISOString() === T.nextPayoutTuesday(r.p).toISOString()), sqlRes.filter((r) => new Date(r.r).toISOString() !== T.nextPayoutTuesday(r.p).toISOString()).slice(0, 3).map((r) => r.p).join());

  // ---- Church: the threshold on the real handler, with the Church earning included in later accumulation ----
  const CALL = () => H.call(u.owner1, "GET", "church/giving-payouts");
  const mature = (gid) => H.db.exec(`alter table public.church_gift_earnings disable trigger church_gift_earnings_guard_trg; update public.church_gift_earnings set available_at = now() - interval '1 day' where gift_id = '${gid}'; alter table public.church_gift_earnings enable trigger church_gift_earnings_guard_trg;`); // TEST ONLY: stands in for a Tuesday passing
  globalThis.__adminFactory = () => F.sessionFor(H.db, null, { role: "service_role" });
  await F.svc(H.db, "update public.platform_settings set church_min_payout_xaf = 5000");
  await mature(g1.id);
  let b = (await CALL()).body;
  eq("Church: only the 475 XAF row has matured, against the live 5000 minimum: Pending / Accumulating", [b.balance.available, b.balance.accumulating, b.balance.minimum], [0, 475, 5000]);
  eq("...and everything not yet withdrawable is Pending (the accumulating 475 plus the 4750 waiting for its Tuesday)", b.balance.held, 475 + 4750);
  eq("...with the next release date", b.next_release_at, nextTue);
  await mature(g2.id);
  b = (await CALL()).body;
  eq("a Tuesday passes: 475 (carried forward) + 4750 = 5225 reaches the minimum and is ALL Available", [b.balance.available, b.balance.accumulating, b.balance.held], [5225, 0, 0]);
  await F.svc(H.db, "update public.platform_settings set church_min_payout_xaf = 10000");
  b = (await CALL()).body;
  eq("the admin raises the minimum to 10000: the same 5225 is Pending / Accumulating again (live setting, nothing hardcoded)", [b.balance.available, b.balance.accumulating, b.balance.minimum], [0, 5225, 10000]);
  const refused = await H.call(u.owner1, "POST", "church/giving-payouts", { body: {} });
  check("the existing request function still enforces the minimum: below it, the request is refused", refused.status === 409 && refused.body.error === "payout_below_minimum", JSON.stringify(refused.body));
  await F.svc(H.db, "update public.platform_settings set church_min_payout_xaf = 5000");
  globalThis.__adminFactory = null;
  b = (await CALL()).body;
  eq("if the minimum cannot be read the dashboard falls back to what it showed before (no threshold); the database still enforces it", [b.balance.available, b.balance.accumulating, b.balance.minimum], [5225, 0, null]);
  globalThis.__adminFactory = () => F.sessionFor(H.db, null, { role: "service_role" });
  const asked = await H.call(u.owner1, "POST", "church/giving-payouts", { body: {} });
  check("at the minimum the owner requests the withdrawal herself: the 5225 XAF (475 + 4750) is claimed in one payout", asked.status === 201 && Number(asked.body.payout.amount) === 5225, JSON.stringify(asked.body));
  b = (await CALL()).body;
  eq("after the request nothing is Available and 5225 is Requested: Tuesday never paid anyone", [b.balance.available, b.balance.requested], [0, 5225]);
  globalThis.__adminFactory = null;

  // ---- re-running the migration changes nothing ----
  const snapshot = async () => JSON.stringify([await rows(`select id::text, available_at from public.music_sale_earnings order by id`), await rows(`select id::text, available_at from public.commerce_sale_earnings order by id`), await rows(`select lane, earning_id::text, old_available_at, new_available_at, moved_at from public.payout_tuesday_transition_backup order by lane, earning_id`)]);
  const s1 = await snapshot();
  await H.db.exec(MIG_TEST);
  check("running the migration again changes no earning and no backup row (idempotent)", (await snapshot()) === s1);
  check("the verify script runs (read-only) after the migration", await H.db.exec(VERIFY).then(() => true, (e) => String(e.message)) === true);

  // ---- the rollback ----
  await H.db.exec(`update public.music_sale_earnings set status = 'requested', payout_id = '${mo(900)}' where id = '${mo(101)}'`); // one moved row is claimed after the transition
  const newBefore = Object.fromEntries((await rows(`select id::text, available_at from public.music_sale_earnings where id in ('${mo(150)}','${mo(151)}') union all select id::text, available_at from public.commerce_sale_earnings where id in ('${po(150)}','${pt(150)}')`)).map((r) => [r.id, new Date(r.available_at).toISOString()]));
  const churchNewBefore = new Date((await churchEarning(g2.id)).available_at).toISOString();
  const churchOldBefore = new Date((await churchEarning(g1.id)).available_at).toISOString();
  await H.db.exec(ROLLBACK);
  const rb = Object.fromEntries((await rows(`select 'm'||id::text k, available_at from public.music_sale_earnings union all select 'c'||id::text, available_at from public.commerce_sale_earnings`)).map((r) => [r.k, new Date(r.available_at).toISOString()]));
  const restorable = ["m" + mo(102), "c" + po(101), "c" + po(102), "c" + pt(101), "c" + pt(104)];
  check("rollback: every moved, still-unclaimed row is back on its ORIGINAL date", restorable.every((k) => rb[k] === before[k]), restorable.filter((k) => rb[k] !== before[k]).join());
  check("rollback: the moved row that was CLAIMED since is left alone (still on the target)", rb["m" + mo(101)] === T99);
  check("rollback: earnings created after the transition are untouched (still on their Tuesday)", Object.entries(newBefore).every(([id, v]) => rb[(id.startsWith(F.id("a", 0).slice(0, 1)) ? "m" : "c") + id] === v), JSON.stringify(newBefore));
  eq("rollback: the Church earnings are untouched (old and new)", [new Date((await churchEarning(g1.id)).available_at).toISOString(), new Date((await churchEarning(g2.id)).available_at).toISOString()], [churchOldBefore, churchNewBefore]);
  const left = await rows(`select tgname from pg_trigger where tgname like '%tuesday_available_at_trg' and not tgisinternal`);
  eq("rollback: the three Tuesday triggers are gone", left, []);
  eq("rollback: the Church guard is still there and ENABLED", (await rows(`select tgenabled from pg_trigger where tgname = 'church_gift_earnings_guard_trg' and not tgisinternal`)).map((g) => g.tgenabled), ["O"]);
  check("rollback: the trigger function is dropped, the helper and the backup table are kept for review", (await rows(`select proname from pg_proc where proname = 'payout_set_tuesday_available_at'`)).length === 0 && (await rows(`select proname from pg_proc where proname = 'next_payout_tuesday'`)).length === 1 && (await rows(`select count(*)::int c from public.payout_tuesday_transition_backup`))[0].c === 6);
  await H.db.exec(`insert into public.product_orders (id, status) values ('${po(60)}','paid'); insert into public.customer_payments (id, status) values ('${cp(60)}','succeeded');
    insert into public.commerce_sale_earnings (id, order_id, payment_id, creator_user_id, net_amount) values ('${po(160)}','${po(60)}','${cp(60)}','${u.owner1}',700)`);
  check("after the rollback a new Shop earning uses the legacy hold again (about 3 days), proving nothing else was disturbed", Math.abs(new Date((await one(`select available_at from public.commerce_sale_earnings where id = '${po(160)}'`)).available_at) - (Date.now() + 3 * 86400_000)) < 120_000);
}

await H.close();
process.exit(summary());
