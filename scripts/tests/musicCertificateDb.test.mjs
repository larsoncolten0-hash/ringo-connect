// The supporter_name migration (2027-01-20_music_supporter_name.sql), attacked OFFLINE (PGlite, synthetic data, no Supabase, no network): it adds ONE nullable column with a 40-character
// check to music_orders, changes nothing else, is re-runnable, leaves every existing order and its payment fields as they were, and its read-only verify file reports ok on the migrated database
// and not-ok before it.
//   Run:  node scripts/tests/musicCertificateDb.test.mjs
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const { PGlite } = await import(process.env.PGLITE_ENTRY || "@electric-sql/pglite");
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8").replace(/\r\n/g, "\n");
let pass = 0, fail = 0;
const check = (name, cond, detail = "") => { if (cond) pass++; else { fail++; console.log("  FAIL:", name, "|", String(detail).slice(0, 500)); } };

const MIG = read("supabase/migrations/2027-01-20_music_supporter_name.sql");
const VERIFY = read("supabase/support/2027-01-20_music_supporter_name.verify.sql");
// the real music_orders columns that matter here (supabase/migrations/2026-09-16_music_commerce.sql, 2026-09-20_music_payments.sql, 2026-09-24_purchase_receipt_emails.sql)
const STUB = `
  create table public.music_orders (
    id uuid primary key default gen_random_uuid(), order_number bigserial unique, profile_id uuid not null, customer_name text not null, customer_email text, customer_phone text not null,
    payment_method text not null default 'cash', payment_status text not null default 'unpaid', status text not null default 'pending', subtotal numeric(10,2) not null default 0, total numeric(10,2) not null default 0,
    pending_fapshi_trans_id text, receipt_email_sent_at timestamptz, created_at timestamptz not null default now());
  insert into public.music_orders (profile_id, customer_name, customer_email, customer_phone, payment_method, payment_status, total, pending_fapshi_trans_id)
  values (gen_random_uuid(), 'Buyer One', 'one@example.com', '670000001', 'mobile_money', 'paid', 4500, 'TX1'), (gen_random_uuid(), 'Buyer Two', null, '670000002', 'mobile_money', 'unpaid', 1500, null);`;
const rows = async (db, sql) => (await db.query(sql)).rows;
const run = async (db, sql) => { try { await db.exec(sql); return { ok: true }; } catch (e) { await db.exec("rollback").catch(() => {}); return { ok: false, msg: String(e.message) }; } };
const checksOf = async (db) => rows(db, VERIFY.replace(/^--.*$/gm, ""));

const db = new PGlite();
await db.exec(STUB);
const before = await rows(db, "select id, customer_name, customer_email, customer_phone, payment_method, payment_status, status, subtotal, total, pending_fapshi_trans_id, created_at from public.music_orders order by order_number");
const cols0 = (await rows(db, "select column_name from information_schema.columns where table_name='music_orders' order by 1")).map((r) => r.column_name);
const beforeChecks = await checksOf(db);
check("verify BEFORE the migration: the column and constraint rows are not ok (so it can tell the migration has not run)", beforeChecks.filter((r) => !r.ok).map((r) => r.label.slice(0, 2)).join() === "01,02", JSON.stringify(beforeChecks.map((r) => [r.label.slice(0, 2), r.ok])));

const r1 = await run(db, MIG);
check("the migration applies", r1.ok, r1.msg);
check("...and applies again (re-runnable)", (await run(db, MIG)).ok);
const cols1 = (await rows(db, "select column_name from information_schema.columns where table_name='music_orders' order by 1")).map((r) => r.column_name);
check("exactly ONE column was added: supporter_name", JSON.stringify(cols1.filter((c) => !cols0.includes(c))) === JSON.stringify(["supporter_name"]) && cols0.every((c) => cols1.includes(c)), JSON.stringify({ cols0, cols1 }));
const col = (await rows(db, "select data_type, is_nullable, column_default from information_schema.columns where table_name='music_orders' and column_name='supporter_name'"))[0];
check("it is nullable text with no default", col && col.data_type === "text" && col.is_nullable === "YES" && col.column_default === null, JSON.stringify(col));
const after = await rows(db, "select id, customer_name, customer_email, customer_phone, payment_method, payment_status, status, subtotal, total, pending_fapshi_trans_id, created_at from public.music_orders order by order_number");
check("every existing order (and its payment fields) is exactly as it was", JSON.stringify(before) === JSON.stringify(after));
check("existing orders have no supporter name (anonymous certificate)", (await rows(db, "select count(*)::int n from public.music_orders where supporter_name is not null"))[0].n === 0);
check("exactly one constraint was added", (await rows(db, "select count(*)::int n from pg_constraint where conrelid='public.music_orders'::regclass and conname='music_orders_supporter_name_len'"))[0].n === 1);
check("40 characters and NULL are accepted", (await run(db, `update public.music_orders set supporter_name = '${"x".repeat(40)}' where customer_name='Buyer One'; update public.music_orders set supporter_name = null where customer_name='Buyer One';`)).ok);
const tooLong = await run(db, `update public.music_orders set supporter_name = '${"x".repeat(41)}' where customer_name='Buyer One'`);
check("41 characters are refused by the database", !tooLong.ok && /music_orders_supporter_name_len/.test(tooLong.msg), tooLong.msg);
check("the paid order's payment_status and total were never touched by a name update", JSON.stringify((await rows(db, "select payment_status, total, pending_fapshi_trans_id from public.music_orders where customer_name='Buyer One'"))[0]) === JSON.stringify({ payment_status: "paid", total: "4500.00", pending_fapshi_trans_id: "TX1" }));
const afterChecks = await checksOf(db);
check("verify AFTER the migration: every row ok", afterChecks.length === 4 && afterChecks.every((r) => r.ok === true), JSON.stringify(afterChecks.filter((r) => !r.ok)));
const sql = MIG.replace(/^--.*$/gm, "");
check("the file is one transaction with only additive statements", /^\s*begin;/m.test(sql) && /commit;\s*$/m.test(sql) && !/\b(drop|delete|truncate|grant|revoke|insert|update)\b/i.test(sql.replace(/raise exception[^;]*;/g, "")));
check("header says NOT APPLIED / for owner approval", /PROPOSED, NOT APPLIED\. FOR OWNER APPROVAL/.test(MIG.split("\n")[0]));

console.log(`\nmusicCertificateDb: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
