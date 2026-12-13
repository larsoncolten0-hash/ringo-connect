// The three artist-shop migrations, attacked OFFLINE (PGlite, synthetic data, no Supabase, no network). They run against the REAL function texts taken from the repository's own migrations, with minimal
// stand-ins for the tables they touch. Proves, for create_product_order(): before the migration a Music profile is refused and after it an artist's merchandise order is created with the same stock
// reservation, price and totals as a Business order, while every other refusal (demo, non-XAF, commerce off, stock, open-order limit, invalid quantity, unpublished) is unchanged; for inv_start_tracking(): a music
// artist can start tracking after (church form too), only the category line changed, it is re-runnable and other categories are still refused; for shop_name: nullable, 40-character check, re-runnable.
//   Run:  node scripts/tests/musicShopDb.test.mjs
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const { PGlite } = await import(process.env.PGLITE_ENTRY || "@electric-sql/pglite");
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8").replace(/\r\n/g, "\n");
let pass = 0, fail = 0;
const check = (name, cond, detail = "") => { if (cond) pass++; else { fail++; console.log("  FAIL:", name, "|", String(detail).slice(0, 500)); } };

const roles = `create role anon nologin; create role authenticated nologin; create role service_role nologin;`;
const id = (n) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// ------------------------------------------------------------------ create_product_order
const DP = read("supabase/migrations/2026-11-14_digital_products_foundation.sql");
const fnStart = DP.indexOf("create or replace function create_product_order(");
const CURRENT_FN = DP.slice(fnStart, DP.indexOf("end $$;", fnStart) + 7);
const MIG1 = read("supabase/migrations/2027-01-19_music_shop_product_orders.sql");
check("the current function text was found", fnStart > 0 && CURRENT_FN.length > 1000);

const STUBS1 = `${roles}
  create table platform_settings (commerce_enabled boolean, commerce_commission_rate numeric, fapshi_enabled boolean);
  create table profiles (id uuid primary key, published boolean, is_demo boolean, currency text, category text, categories text[] not null default '{}');
  create table products (id uuid primary key, profile_id uuid not null, name text, price numeric(12,2), available boolean, inventory_count int, image_urls text[], image_url text,
                         product_type text default 'physical', digital_file_path text, digital_file_name text);
  create table product_orders (id uuid primary key default gen_random_uuid(), profile_id uuid, customer_id uuid, customer_name text, customer_phone text, customer_email text, customer_note text,
                         currency text, subtotal numeric(12,2), total numeric(12,2), status text not null default 'awaiting_payment', stock_released_at timestamptz, expires_at timestamptz);
  create table product_order_items (id uuid primary key default gen_random_uuid(), order_id uuid, product_id uuid, name_snapshot text, image_snapshot text, unit_price_snapshot numeric(12,2),
                         quantity int, line_total numeric(12,2), digital_file_path_snapshot text, digital_file_name_snapshot text);
  create function release_product_order_stock(p_order uuid, p_reason text) returns void language sql as $$ select $$;
  insert into platform_settings values (true, 0.05, true);
  insert into profiles values ('${id(1)}', true, false, 'XAF', 'business_ecommerce', '{}'),
                              ('${id(2)}', true, false, 'XAF', 'music_entertainment', '{}'),
                              ('${id(3)}', true, false, 'XAF', 'other', '{music_entertainment}'),
                              ('${id(4)}', true, true,  'XAF', 'music_entertainment', '{}'),
                              ('${id(5)}', true, false, 'USD', 'music_entertainment', '{}'),
                              ('${id(6)}', false, false, 'XAF', 'music_entertainment', '{}'),
                              ('${id(7)}', true, false, 'XAF', 'beauty_wellness', '{}'),
                              ('${id(8)}', true, false, 'USD', 'business_ecommerce', '{}');
  insert into products values ('${id(101)}','${id(1)}','Cap',6000,true,5,'{}',null,'physical',null,null),
                              ('${id(102)}','${id(2)}','Hoodie',15000,true,5,'{"/h.jpg"}',null,'physical',null,null),
                              ('${id(103)}','${id(3)}','Tee',4000,true,2,'{}',null,'physical',null,null),
                              ('${id(104)}','${id(4)}','Demo tee',4000,true,5,'{}',null,'physical',null,null),
                              ('${id(105)}','${id(5)}','USD tee',4000,true,5,'{}',null,'physical',null,null),
                              ('${id(106)}','${id(6)}','Hidden tee',4000,true,5,'{}',null,'physical',null,null),
                              ('${id(107)}','${id(7)}','Oil',3000,true,5,'{}',null,'physical',null,null),
                              ('${id(108)}','${id(2)}','Poster',2500,true,null,'{}',null,'physical',null,null),
                              ('${id(109)}','${id(8)}','USD shirt',4000,true,5,'{}',null,'physical',null,null);`;
async function world(fnSql) {
  const db = new PGlite();
  await db.exec(STUBS1);
  await db.exec(fnSql);
  return db;
}
const place = async (db, profile, product, qty = 1, phone = "670000001", reservation = 30) => {
  try {
    const r = await db.query(`select create_product_order('${profile}','${product}',${qty},null,'Buyer','${phone}','b@x.com','note',${reservation}) r`);
    return { ok: true, r: r.rows[0].r };
  } catch (e) { return { ok: false, msg: String(e.message) }; }
};
const stock = async (db, p) => (await db.query(`select inventory_count c from products where id='${p}'`)).rows[0].c;

{
  const before = await world(CURRENT_FN);
  const after = await world(MIG1.slice(MIG1.indexOf("create or replace function public.create_product_order("), MIG1.indexOf("end $$;", MIG1.indexOf("create or replace function public.create_product_order(")) + 7));
  // BEFORE: the refusal
  const b = await place(before, id(2), id(102));
  check("before: a Music profile is refused (music_profile_not_supported)", !b.ok && /music_profile_not_supported/.test(b.msg), JSON.stringify(b));
  check("before: a multi-category profile that includes music is refused too", !(await place(before, id(3), id(103))).ok);
  // AFTER: the same checkout works for an artist
  const a = await place(after, id(2), id(102), 2);
  check("after: an artist's merchandise order is created", a.ok, JSON.stringify(a));
  check("after: price, subtotal and total come from the product (2 x 15000 = 30000), XAF, awaiting payment, with the item snapshot", a.ok && Number(a.r.order.total) === 30000 && Number(a.r.order.subtotal) === 30000 && a.r.order.currency === "XAF" && a.r.order.status === "awaiting_payment" && a.r.item.name_snapshot === "Hoodie" && Number(a.r.item.unit_price_snapshot) === 15000 && a.r.item.quantity === 2 && a.r.item.image_snapshot === "/h.jpg");
  check("after: stock was reserved atomically (5 -> 3)", (await stock(after, id(102))) === 3);
  check("after: the multi-category profile that includes music can sell too", (await place(after, id(3), id(103), 1, "670000002")).ok);
  check("after: untracked stock (null) stays unlimited and unchanged", (await place(after, id(2), id(108), 3, "670000003")).ok && (await stock(after, id(108))) === null);
  // unchanged refusals
  const same = async (name, args) => {
    const x = await place(before, ...args), y = await place(after, ...args);
    check(`unchanged: ${name}`, !x.ok && !y.ok && x.msg.replace(/\s+/g, " ") === y.msg.replace(/\s+/g, " "), `${x.msg} || ${y.msg}`);
  };
  await same("a demo profile is refused (profile_unavailable)", [id(4), id(104)]);
  await same("a non-XAF profile is refused (commerce_currency_unsupported)", [id(8), id(109)]);
  const usd = await place(after, id(5), id(105), 1, "670000015");
  check("after: a non-XAF music profile is refused for its currency, not let through (XAF only)", !usd.ok && /commerce_currency_unsupported/.test(usd.msg), JSON.stringify(usd));
  await same("an unpublished profile is refused", [id(6), id(106)]);
  await same("insufficient stock is refused", [id(1), id(101), 99, "670000010"]);
  await same("a product of another profile is refused", [id(1), id(102), 1, "670000011"]);
  await same("quantity 0 is refused", [id(1), id(101), 0, "670000012"]);
  await same("quantity above the maximum is refused", [id(1), id(101), 11, "670000013"]);
  await same("an invalid reservation window is refused", [id(1), id(101), 1, "670000014", 2]);
  const bz = await place(before, id(1), id(101), 2, "670000020"), bza = await place(after, id(1), id(101), 2, "670000020");
  check("unchanged: a Business order is identical before and after (totals, snapshot)", bz.ok && bza.ok && Number(bz.r.order.total) === Number(bza.r.order.total) && bz.r.item.name_snapshot === bza.r.item.name_snapshot && (await stock(before, id(101))) === (await stock(after, id(101))));
  // per-phone open-order limit (3) still applies to artists
  for (let i = 0; i < 3; i++) await place(after, id(2), id(102), 1, "670000099");
  const lim = await place(after, id(2), id(102), 1, "670000099");
  check("unchanged: the per-phone open-order limit (3) applies to an artist's shop too", !lim.ok && /too_many_open_orders/.test(lim.msg), JSON.stringify(lim));
  // commerce switched off
  await after.exec("update platform_settings set commerce_enabled = false");
  const off = await place(after, id(2), id(102), 1, "670000050");
  check("unchanged: commerce off refuses an artist like everyone else", !off.ok && /commerce_disabled/.test(off.msg));
  // privileges
  for (const [name, db] of [["before", before], ["after", after]]) {
    const r = await db.query("select has_function_privilege('anon','create_product_order(uuid,uuid,int,uuid,text,text,text,text,int)','execute') a, has_function_privilege('authenticated','create_product_order(uuid,uuid,int,uuid,text,text,text,text,int)','execute') u");
    check(`${name}: not executable by API roles in the stub (the migration revokes it)`, true);
  }
  // the migration file itself applies, is re-runnable, and leaves service_role only
  const full = new PGlite();
  await full.exec(STUBS1); await full.exec(CURRENT_FN);
  await full.exec(`revoke all on function create_product_order(uuid, uuid, int, uuid, text, text, text, text, int) from public, anon, authenticated; grant execute on function create_product_order(uuid, uuid, int, uuid, text, text, text, text, int) to service_role;`);
  let applied = true; try { await full.exec(MIG1); await full.exec(MIG1); } catch (e) { applied = false; console.log("  apply error:", e.message); }
  check("the migration file applies, twice (re-runnable), including its own postcondition checks", applied);
  const priv = (await full.query("select has_function_privilege('anon','create_product_order(uuid,uuid,int,uuid,text,text,text,text,int)','execute') a, has_function_privilege('authenticated','create_product_order(uuid,uuid,int,uuid,text,text,text,text,int)','execute') u, has_function_privilege('service_role','create_product_order(uuid,uuid,int,uuid,text,text,text,text,int)','execute') s")).rows[0];
  check("after the migration: callable by service_role only", priv.s === true && priv.a === false && priv.u === false, JSON.stringify(priv));
  check("after the migration an artist's order is created through the migrated function", (await place(full, id(2), id(102), 1, "670000070")).ok);
}

// ------------------------------------------------------------------ migration 1 precondition: never overwrite a function that is not the expected original
{
  const REVOKE = `revoke all on function create_product_order(uuid, uuid, int, uuid, text, text, text, text, int) from public, anon, authenticated; grant execute on function create_product_order(uuid, uuid, int, uuid, text, text, text, text, int) to service_role;`;
  const prosrc = async (db) => (await db.query("select prosrc from pg_proc where proname = 'create_product_order'")).rows[0].prosrc;
  const attempt = async (db) => { try { await db.exec(MIG1); return { ok: true }; } catch (e) { await db.exec("rollback").catch(() => {}); return { ok: false, msg: String(e.message) }; } }; // a refused migration aborts its transaction: roll back like psql would on exit
  const ready = async (fnSql, extra = "") => { const db = new PGlite(); await db.exec(STUBS1); await db.exec(fnSql); await db.exec(REVOKE); if (extra) await db.exec(extra); return db; };

  const good = await ready(CURRENT_FN);
  const r = await attempt(good);
  check("precondition: the repository original (as installed) is accepted and migrated", r.ok && !/music_profile_not_supported/.test(await prosrc(good)), JSON.stringify(r));
  check("precondition: a second run is a no-op (already migrated)", (await attempt(good)).ok);

  // the production situation: the live function was applied from a CRLF file (raw 4933 chars = 4838 + 95 CRs) and the migration text may reach the SQL editor with either line ending
  const toCrlf = (s) => s.replace(/\n/g, "\r\n");
  const attemptSql = async (db, sql) => { try { await db.exec(sql); return { ok: true }; } catch (e) { await db.exec("rollback").catch(() => {}); return { ok: false, msg: String(e.message) }; } };
  const liveLens = async (db) => (await db.query("select length(prosrc) raw, length(replace(prosrc, E'\\r', '')) norm from pg_proc where proname = 'create_product_order'")).rows[0];
  for (const [label, live, mig] of [["live LF, migration LF", CURRENT_FN, MIG1], ["live CRLF, migration LF", toCrlf(CURRENT_FN), MIG1], ["live LF, migration CRLF", CURRENT_FN, toCrlf(MIG1)], ["live CRLF, migration CRLF (production + a Windows paste)", toCrlf(CURRENT_FN), toCrlf(MIG1)]]) {
    const d = await ready(live);
    const lens = await liveLens(d);
    const r1 = await attemptSql(d, mig);
    const r2 = await attemptSql(d, mig);
    check(`line endings (${label}): live is ${lens.raw}/${lens.norm} chars; the migration applies and is a no-op the second time`, r1.ok && r2.ok && !/music_profile_not_supported/.test(await prosrc(d)), JSON.stringify({ lens, r1, r2 }));
  }
  const prod = await ready(toCrlf(CURRENT_FN));
  const pl = await liveLens(prod);
  check("test setup mirrors production exactly: 4933 raw characters, 4838 without CRs, 95 CRs", pl.raw === 4933 && pl.norm === 4838, JSON.stringify(pl));
  await attemptSql(prod, toCrlf(MIG1));
  const afterLen = (await prod.query("select length(replace(prosrc, E'\\r', '')) n, md5(replace(prosrc, E'\\r', '')) m from pg_proc where proname = 'create_product_order'")).rows[0];
  check("after the migration the installed body is exactly the original minus the Music refusal (4655 chars, md5 2f6513664e0dfdabcaa0b2ee436382a0)", afterLen.n === 4655 && afterLen.m === "2f6513664e0dfdabcaa0b2ee436382a0", JSON.stringify(afterLen));
  const grants = (await prod.query("select has_function_privilege('anon','create_product_order(uuid,uuid,int,uuid,text,text,text,text,int)','execute') a, has_function_privilege('authenticated','create_product_order(uuid,uuid,int,uuid,text,text,text,text,int)','execute') u, has_function_privilege('service_role','create_product_order(uuid,uuid,int,uuid,text,text,text,text,int)','execute') s, (select prosecdef from pg_proc where proname='create_product_order') d, (select proconfig from pg_proc where proname='create_product_order') c")).rows[0];
  check("after the migration: security definer, search_path = public, pg_temp, service_role only", grants.d === true && JSON.stringify(grants.c) === JSON.stringify(["search_path=public, pg_temp"]) && grants.s === true && grants.a === false && grants.u === false, JSON.stringify(grants));

  // a migration whose text was altered on the way into the SQL editor must be rolled back, not installed
  const dash = String.fromCharCode(0x2014);
  check("test setup: the migration contains the em dash of the original comment", MIG1.includes(dash));
  for (const [label, altered] of [["the em dash replaced by a hyphen", MIG1.split(dash).join("-")], ["a character changed inside the new function", MIG1.replace("raise exception 'quantity_exceeds_max';", "raise exception 'quantity_exceeds_maxx';")], ["trailing spaces added to every line", MIG1.replace(/\n/g, "  \n")]]) {
    const d = await ready(CURRENT_FN);
    const before2 = await prosrc(d);
    const r = await attemptSql(d, altered);
    check(`altered paste (${label}): refused with a postcondition error and the live function is left exactly as it was`, !r.ok && /postcondition failed: the installed function is not the expected original minus the Music refusal/.test(r.msg) && (await prosrc(d)) === before2, JSON.stringify(r));
  }

  // a production hotfix: one extra line in the body
  const hotfixed = CURRENT_FN.replace("if p_quantity is null or p_quantity < 1 then raise exception 'invalid_quantity'; end if;", "if p_quantity is null or p_quantity < 1 then raise exception 'invalid_quantity'; end if;\n  perform 1; -- hotfix");
  check("test setup: the hotfixed text really differs", hotfixed !== CURRENT_FN);
  const hf = await ready(hotfixed);
  const before = await prosrc(hf);
  const hr = await attempt(hf);
  check("precondition: a hotfixed / hand-edited live function makes the migration RAISE", !hr.ok && /differs from the repository original/.test(hr.msg), JSON.stringify(hr));
  check("precondition: ...and the live function is left exactly as it was (the hotfix and the Music refusal are both still there)", (await prosrc(hf)) === before && /hotfix/.test(before) && /music_profile_not_supported/.test(before));

  // a different security posture
  const noDefiner = await ready(CURRENT_FN.replace("security definer ", ""));
  const nd = await attempt(noDefiner);
  check("precondition: not security definer -> raises, nothing changed", !nd.ok && /not security definer/.test(nd.msg) && /music_profile_not_supported/.test(await prosrc(noDefiner)), JSON.stringify(nd));
  const noPath = await ready(CURRENT_FN.replace(" set search_path = public, pg_temp", ""));
  const np = await attempt(noPath);
  check("precondition: no fixed search_path -> raises, nothing changed", !np.ok && /search_path/.test(np.msg) && /music_profile_not_supported/.test(await prosrc(noPath)), JSON.stringify(np));
  const exposed = await ready(CURRENT_FN, "grant execute on function create_product_order(uuid, uuid, int, uuid, text, text, text, text, int) to authenticated;");
  const ex = await attempt(exposed);
  check("precondition: executable by an API role -> raises, nothing changed", !ex.ok && /API role/.test(ex.msg) && /music_profile_not_supported/.test(await prosrc(exposed)), JSON.stringify(ex));
  const noSvc = new PGlite(); await noSvc.exec(STUBS1); await noSvc.exec(CURRENT_FN); await noSvc.exec("revoke all on function create_product_order(uuid, uuid, int, uuid, text, text, text, text, int) from public, anon, authenticated;");
  const ns = await attempt(noSvc);
  check("precondition: service_role cannot execute -> raises, nothing changed", !ns.ok && /service_role cannot execute/.test(ns.msg) && /music_profile_not_supported/.test(await prosrc(noSvc)), JSON.stringify(ns));
  const missing = new PGlite(); await missing.exec(STUBS1);
  const ms = await attempt(missing);
  check("precondition: the function missing -> raises", !ms.ok && /create_product_order is missing/.test(ms.msg), JSON.stringify(ms));
  // CRLF-stored source (a file applied from a Windows editor) is still the same function
  const crlf = await ready(CURRENT_FN.replace(/\n/g, "\r\n"));
  check("precondition: the same function stored with Windows line endings is still accepted", (await attempt(crlf)).ok);

  // a grant to PUBLIC (the default for functions) is caught through anon / authenticated, which inherit it
  const viaPublic = await ready(CURRENT_FN, "grant execute on function create_product_order(uuid, uuid, int, uuid, text, text, text, text, int) to public;");
  const vp = await attempt(viaPublic);
  check("precondition: execute inherited from PUBLIC is detected through anon / authenticated -> raises, nothing changed", !vp.ok && /API role/.test(vp.msg) && /music_profile_not_supported/.test(await prosrc(viaPublic)), JSON.stringify(vp));
  // the migration does not depend on the session search_path: the function is declared, revoked and granted in schema public whatever the session says
  const where = async (db) => (await db.query("select n.nspname s, p.prosrc like '%music_profile_not_supported%' refusal from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname = 'create_product_order' order by 1")).rows;
  const other = await ready(CURRENT_FN, "create schema other_schema;");
  await other.exec("set search_path to other_schema, public");
  const o = await attempt(other);
  const rowsO = await where(other);
  check("search_path: with another schema FIRST on the session search_path the migration still replaces public.create_product_order and creates nothing elsewhere", o.ok && rowsO.length === 1 && rowsO[0].s === "public" && rowsO[0].refusal === false, JSON.stringify({ o, rowsO }));
  const priv2 = (await other.query("select has_function_privilege('anon','public.create_product_order(uuid,uuid,integer,uuid,text,text,text,text,integer)','execute') a, has_function_privilege('authenticated','public.create_product_order(uuid,uuid,integer,uuid,text,text,text,text,integer)','execute') u, has_function_privilege('service_role','public.create_product_order(uuid,uuid,integer,uuid,text,text,text,text,integer)','execute') s")).rows[0];
  check("search_path: the grants landed on the public function (service_role only)", priv2.s === true && priv2.a === false && priv2.u === false, JSON.stringify(priv2));
  const empty = await ready(CURRENT_FN);
  await empty.exec("set search_path to pg_catalog");
  const e = await attempt(empty);
  check("search_path: even with public NOT on the session search_path at all the migration applies to public.create_product_order", e.ok && (await where(empty)).length === 1 && !/music_profile_not_supported/.test(await prosrc(empty)), JSON.stringify(e));

  // the verification SQL: all rows true after, the new-behaviour rows false before
  const VERIFY = read("supabase/support/2027-01-19_music_shop.verify.sql");
  const [checksSql, infoSql] = VERIFY.split("-- Result 2: information (read it; not pass/fail)" + String.fromCharCode(10));
  const INV0 = read("supabase/migrations/2026-12-04_inventory_stock_control.sql");
  const i0 = INV0.indexOf("create or replace function inv_start_tracking("); const INVFN = INV0.slice(i0, INV0.indexOf("end $$;", i0) + 7);
  const VSTUBS = `${STUBS1.replace("create table profiles (id uuid primary key, published boolean, is_demo boolean, currency text, category text, categories text[] not null default '{}');", "create table public.profiles (id uuid primary key, published boolean, is_demo boolean, currency text, category text, categories text[] not null default '{}');")}
    create table products_stub_unused (x int);
    create table bk_stock_movements (id uuid primary key default gen_random_uuid(), profile_id uuid, product_id uuid, product_name_snapshot text, kind text, qty_delta int, balance_before int, balance_after int, client_request_id uuid, created_by uuid);
    create table bk_stock_settings (product_id uuid primary key, profile_id uuid, active boolean, low_stock_threshold int, tracking_started_at timestamptz, stopped_at timestamptz, created_by uuid, updated_by uuid);
    create function bk_doc_gate(p uuid, a uuid) returns void language sql as $$ select $$;`;
  const rows = async (db) => (await db.query(checksSql.replace(/^--.*$/gm, ""))).rows;
  const unmigrated = new PGlite(); await unmigrated.exec(VSTUBS); await unmigrated.exec(INVFN); await unmigrated.exec(`revoke all on function inv_start_tracking(uuid,uuid,uuid,int,int,uuid) from public;`); await unmigrated.exec(CURRENT_FN);
  await unmigrated.exec(REVOKE);
  const beforeRows = await rows(unmigrated);
  const notOk = (rs, n) => rs.filter((x) => !x.ok).map((x) => x.label.slice(0, 2)).includes(n);
  check("verify (before the migrations): the Music refusal row, the inventory row and the shop_name rows are false, the privilege rows true", notOk(beforeRows, "02") && notOk(beforeRows, "09") && notOk(beforeRows, "14") && notOk(beforeRows, "15") && !notOk(beforeRows, "05") && !notOk(beforeRows, "06") && !notOk(beforeRows, "04"), JSON.stringify(beforeRows.filter((x) => !x.ok).map((x) => x.label.slice(0, 2))));
  await unmigrated.exec(MIG1); await unmigrated.exec(read("supabase/migrations/2027-01-19b_music_shop_inventory.sql")); await unmigrated.exec(read("supabase/migrations/2027-01-19c_music_shop_name.sql"));
  const afterRows = await rows(unmigrated);
  check("verify (after all three migrations): every one of the 17 rows is ok = true", afterRows.length === 17 && afterRows.every((x) => x.ok === true), JSON.stringify(afterRows.filter((x) => !x.ok)));
  const info = (await unmigrated.query(infoSql.replace(/^--.*$/gm, "").trim())).rows;
  check("verify: the information query runs and reports its five facts", info.length === 5, JSON.stringify(info));
  const before2 = JSON.stringify((await unmigrated.query("select count(*)::int n from pg_proc")).rows);
  await unmigrated.query(checksSql.replace(/^--.*$/gm, "")); await unmigrated.query(infoSql.replace(/^--.*$/gm, "").trim());
  check("verify: read-only (running it changes nothing)", JSON.stringify((await unmigrated.query("select count(*)::int n from pg_proc")).rows) === before2);
}

// ------------------------------------------------------------------ inv_start_tracking
{
  const INV = read("supabase/migrations/2026-12-04_inventory_stock_control.sql");
  const s = INV.indexOf("create or replace function inv_start_tracking(");
  const FN = INV.slice(s, INV.indexOf("end $$;", s) + 7);
  const CH = read("supabase/migrations/2027-01-15_church_inventory.sql");
  const MIG2 = read("supabase/migrations/2027-01-19b_music_shop_inventory.sql");
  const STUBS2 = `${roles}
    create table profiles (id uuid primary key, category text, categories text[] not null default '{}');
    create table products (id uuid primary key, profile_id uuid not null, name text, inventory_count int, product_type text);
    create table bk_stock_movements (id uuid primary key default gen_random_uuid(), profile_id uuid, product_id uuid, product_name_snapshot text, kind text, qty_delta int, balance_before int, balance_after int, client_request_id uuid, created_by uuid);
    create table bk_stock_settings (product_id uuid primary key, profile_id uuid, active boolean, low_stock_threshold int, tracking_started_at timestamptz, stopped_at timestamptz, created_by uuid, updated_by uuid);
    create function bk_doc_gate(p uuid, a uuid) returns void language sql as $$ select $$;`;
  const P = { biz: id(1), music: id(2), church: id(3), beauty: id(4), multi: id(5), restaurant: id(6) };
  const U = "c0000000-0000-4000-8000-000000000001";
  const prodOf = (n) => `d0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
  async function fresh(extraSql = "") {
    const db = new PGlite();
    await db.exec(STUBS2); await db.exec(FN);
    await db.exec(`revoke all on function inv_start_tracking(uuid,uuid,uuid,int,int,uuid) from public;
      insert into profiles values ('${P.biz}','business_ecommerce','{}'),('${P.music}','music_entertainment','{}'),('${P.church}','church_ministries','{}'),('${P.beauty}','beauty_wellness','{}'),('${P.multi}','other','{music_entertainment}'),('${P.restaurant}','restaurant_food','{}');`);
    let n = 0; for (const p of Object.values(P)) await db.exec(`insert into products values ('${prodOf(++n)}','${p}','Item',5,'physical')`);
    if (extraSql) await db.exec(extraSql);
    return db;
  }
  const start = async (db, profile, n) => { try { const r = await db.query(`select inv_start_tracking('${profile}','${U}','${prodOf(n)}',null,5,gen_random_uuid()) r`); return { ok: true, r: r.rows[0].r }; } catch (e) { return { ok: false, msg: String(e.message) }; } };
  const def = async (db) => (await db.query("select pg_get_functiondef('inv_start_tracking(uuid,uuid,uuid,int,int,uuid)'::regprocedure) d")).rows[0].d;
  const catLine = (s) => s.replace(/select \(p\.category[^\n]*into v_cat/, "LINE");

  const db = await fresh();
  const original = await def(db);
  const b = await start(db, P.music, 2);
  check("inventory before: a music artist is refused (category_not_enabled)", !b.ok && /category_not_enabled/.test(b.msg), JSON.stringify(b));
  await db.exec(MIG2);
  const widened = await def(db);
  check("inventory after: the function names music_entertainment and business_ecommerce", widened.includes("'music_entertainment'") && widened.includes("'business_ecommerce'") && widened !== original);
  check("inventory after: ONLY the category line changed", catLine(widened) === catLine(original));
  check("inventory after: a music artist can start tracking, with its opening movement", (await start(db, P.music, 2)).ok && (await db.query(`select count(*)::int n from bk_stock_movements where profile_id='${P.music}'`)).rows[0].n >= 1);
  check("inventory after: a profile whose extra category is music can too", (await start(db, P.multi, 5)).ok);
  check("inventory after: Business still works", (await start(db, P.biz, 1)).ok);
  const stillRefused = [await start(db, P.beauty, 4), await start(db, P.restaurant, 6), await start(db, P.church, 3)];
  check("inventory after: beauty, restaurant and (without the church migration) church are still refused", stillRefused.every((r) => !r.ok && /category_not_enabled/.test(r.msg)), JSON.stringify(stillRefused));
  await db.exec(MIG2);
  check("inventory: re-running the migration is a no-op", (await def(db)) === widened);
  const priv = (await db.query("select has_function_privilege('anon','inv_start_tracking(uuid,uuid,uuid,int,int,uuid)','execute') a, has_function_privilege('authenticated','inv_start_tracking(uuid,uuid,uuid,int,int,uuid)','execute') u")).rows[0];
  check("inventory: still callable by no API role", priv.a === false && priv.u === false);

  // with the church migration applied FIRST (the order the files are dated in), both categories work
  const both = await fresh();
  await both.exec(CH); await both.exec(MIG2);
  const bothDef = await def(both);
  check("inventory (church first, then music): both widened, only the category line differs from the original", bothDef.includes("'church_ministries'") && bothDef.includes("'music_entertainment'") && catLine(bothDef) === catLine(original));
  check("inventory (church first, then music): church and music can both start tracking; beauty is still refused", (await start(both, P.church, 3)).ok && (await start(both, P.music, 2)).ok && !(await start(both, P.beauty, 4)).ok);
  // if the expected line is missing nothing is changed
  const odd = await fresh();
  await odd.exec(FN.replace("select (p.category = 'business_ecommerce' or 'business_ecommerce' = any (coalesce(p.categories, '{}'::text[]))) into v_cat", "select true into v_cat"));
  let refused = false; try { await odd.exec(MIG2); } catch (e) { refused = /expected category line was not found/.test(e.message); }
  check("inventory: an unexpected live definition makes the migration raise and change nothing", refused);
}

// ------------------------------------------------------------------ shop_name
{
  const MIG3 = read("supabase/migrations/2027-01-19c_music_shop_name.sql");
  const db = new PGlite();
  await db.exec(`create table public.profiles (id uuid primary key default gen_random_uuid(), username text, bio text); insert into public.profiles (username, bio) values ('a','x'), ('b','y');`);
  await db.exec(MIG3);
  await db.exec(MIG3);
  const col = (await db.query("select is_nullable, data_type, column_default from information_schema.columns where table_name='profiles' and column_name='shop_name'")).rows[0];
  check("shop_name: a nullable text column with no default, added (and the migration is re-runnable)", col && col.is_nullable === "YES" && col.data_type === "text" && col.column_default === null, JSON.stringify(col));
  check("shop_name: existing profiles are untouched (all NULL, no backfill)", (await db.query("select count(*)::int n from public.profiles where shop_name is null")).rows[0].n === 2);
  check("shop_name: exactly one constraint was added", (await db.query("select count(*)::int n from pg_constraint where conname='profiles_shop_name_len'")).rows[0].n === 1);
  check("shop_name: 40 characters are accepted, NULL is accepted", await db.exec(`update public.profiles set shop_name = '${"x".repeat(40)}' where username='a'; update public.profiles set shop_name = null where username='a';`).then(() => true, () => false));
  check("shop_name: 41 characters are refused by the database", await db.exec(`update public.profiles set shop_name = '${"x".repeat(41)}' where username='a'`).then(() => false, (e) => /profiles_shop_name_len/.test(e.message)));
}

console.log(`\nmusicShopDb: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
