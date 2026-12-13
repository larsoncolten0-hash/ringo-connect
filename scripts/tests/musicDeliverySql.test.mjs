// The music delivery migration (supabase/migrations/2026-12-12_music_delivery_emails.sql) executed VERBATIM against in-memory PostgreSQL (PGlite, a real PostgreSQL engine in WASM).
// Nothing here connects to Supabase or any real database, never reads .env.local, and the migration is only ever applied to a scratch in-memory database.
//
// Stand-ins: the Supabase roles (anon, authenticated, service_role with BYPASSRLS) and Supabase's DEFAULT PRIVILEGES (new public tables / functions are granted to those three roles,
// which is what the live project does — verified read-only against email_delivery_logs), plus a one-column music_orders table for the foreign key.
// Not covered (PGlite is one connection): true multi-session lock contention. Statement-level atomicity of the claim is still exercised by firing concurrent claims.
//   Run:  node scripts/tests/musicDeliverySql.test.mjs
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const SQL_PATH = path.join(REPO, "supabase/migrations/2026-12-12_music_delivery_emails.sql");
const sql = fs.readFileSync(SQL_PATH, "utf8").replace(/\r\n/g, "\n");
const { PGlite } = await import(process.env.PGLITE_ENTRY || "@electric-sql/pglite");

const results = [];
const check = (name, cond, detail = "") => {
  results.push({ name, pass: !!cond });
  if (!cond) console.log("  FAIL:", name, "|", detail);
};

const db = new PGlite();
await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  create table public.music_orders (id uuid primary key default gen_random_uuid());
`);
const orderCols = async () => (await db.query(`select column_name, data_type from information_schema.columns where table_name = 'music_orders' order by 1`)).rows.map((r) => `${r.column_name}:${r.data_type}`).join();
const objectsBefore = (await db.query(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r','v','S','i') order by 1`)).rows.map((r) => r.relname).join();
const orderColsBefore = await orderCols();

// Run as a role the way PostgREST would (set role ... reset role).
const as = async (role, text, params = []) => {
  await db.exec(`set role ${role}`);
  try { return await db.query(text, params); } finally { await db.exec("reset role"); }
};
const asErr = async (role, text, params = []) => { try { await as(role, text, params); return null; } catch (e) { return e; } };

// ---------------------------------------------------------------------------------------------------------------
// 1. Applies cleanly, is idempotent, and is additive
// ---------------------------------------------------------------------------------------------------------------
let applyErr = null;
try { await db.exec(sql); } catch (e) { applyErr = e; }
check("migration executes without error on a fresh database", applyErr === null, applyErr?.message);
let againErr = null;
try { await db.exec(sql); } catch (e) { againErr = e; }
check("migration is idempotent (second run is a no-op, no error)", againErr === null, againErr?.message);

const objectsAfter = (await db.query(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r','v','S','i') order by 1`)).rows.map((r) => r.relname);
check("the only new relations are the table and its two indexes", objectsAfter.filter((r) => !objectsBefore.split(",").includes(r)).sort().join() === "music_delivery_emails,music_delivery_emails_due_idx,music_delivery_emails_pkey,music_delivery_emails_token_hash_idx,music_delivery_emails_order_id_key".split(",").sort().join(), objectsAfter.join());
check("the existing table (music_orders) is untouched: same columns", (await orderCols()) === orderColsBefore);
check("no policy, trigger or rule was created on any existing table", (await db.query(`select count(*)::int n from pg_policies`)).rows[0].n === 0 && (await db.query(`select count(*)::int n from pg_trigger where not tgisinternal`)).rows[0].n === 0);
check("exactly two functions were created", (await db.query(`select count(*)::int n from pg_proc where pronamespace = 'public'::regnamespace`)).rows[0].n === 2);
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
check("no statement deletes or rewrites existing data (no drop / truncate / delete / alter of another table)", !/\b(drop|truncate)\b/i.test(code) && !/delete\s+from/i.test(code) && !/alter\s+table\s+(?!music_delivery_emails)/i.test(code));

// ---------------------------------------------------------------------------------------------------------------
// 2. RLS and privileges (tested against Supabase-style default privileges)
// ---------------------------------------------------------------------------------------------------------------
check("RLS is enabled on the table", (await db.query(`select relrowsecurity from pg_class where relname = 'music_delivery_emails'`)).rows[0].relrowsecurity === true);
check("no RLS policy exists on the table (so anon/authenticated could never read even if granted)", (await db.query(`select count(*)::int n from pg_policies where tablename = 'music_delivery_emails'`)).rows[0].n === 0);
const TABLE_PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
for (const role of ["anon", "authenticated"]) {
  const has = [];
  for (const p of TABLE_PRIVS) if ((await db.query(`select has_table_privilege('${role}', 'public.music_delivery_emails', '${p}') as ok`)).rows[0].ok) has.push(p);
  check(`${role} has NO table privilege (despite the default-privileges grant)`, has.length === 0, has.join());
}
check("PUBLIC has no table privilege", (await db.query(`select count(*)::int n from information_schema.role_table_grants where table_name = 'music_delivery_emails' and grantee = 'PUBLIC'`)).rows[0].n === 0);
{
  const has = [];
  for (const p of TABLE_PRIVS) if ((await db.query(`select has_table_privilege('service_role', 'public.music_delivery_emails', '${p}') as ok`)).rows[0].ok) has.push(p);
  check("service_role has exactly SELECT, INSERT, UPDATE, DELETE (no TRUNCATE / REFERENCES / TRIGGER)", has.join() === "SELECT,INSERT,UPDATE,DELETE", has.join());
}
for (const fn of ["claim_music_delivery(uuid, int)", "restart_music_delivery(uuid, int)"]) {
  const ex = async (role) => (await db.query(`select has_function_privilege('${role}', 'public.${fn}', 'EXECUTE') as ok`)).rows[0].ok;
  check(`${fn}: anon and authenticated cannot execute`, !(await ex("anon")) && !(await ex("authenticated")));
  check(`${fn}: service_role can execute`, await ex("service_role"));
  check(`${fn}: PUBLIC cannot execute (no PUBLIC entry in the ACL)`, (await db.query(`select count(*)::int n from pg_proc p, lateral aclexplode(p.proacl) a where p.proname = '${fn.split("(")[0]}' and a.grantee = 0`)).rows[0].n === 0);
}
const denied = await asErr("anon", `select * from public.music_delivery_emails`);
check("anon reading the table is refused with permission denied (42501)", denied?.code === "42501", denied?.message);
const deniedFn = await asErr("authenticated", `select * from claim_music_delivery(gen_random_uuid())`);
check("authenticated calling the claim function is refused (42501)", deniedFn?.code === "42501", deniedFn?.message);
const deniedFn2 = await asErr("anon", `select * from restart_music_delivery(gen_random_uuid())`);
check("anon calling the restart function is refused (42501)", deniedFn2?.code === "42501", deniedFn2?.message);

// ---------------------------------------------------------------------------------------------------------------
// 3. Constraints
// ---------------------------------------------------------------------------------------------------------------
const mkOrder = async () => (await db.query(`insert into public.music_orders default values returning id`)).rows[0].id;
const insertRow = (order, extra = "") => as("service_role", `insert into public.music_delivery_emails (order_id, recipient_email ${extra ? "," + extra.cols : ""}) values ($1, 'fan@example.com' ${extra ? "," + extra.vals : ""}) returning *`, [order]);
const o1 = await mkOrder();
const r1 = (await insertRow(o1)).rows[0];
check("service_role can insert; defaults: awaiting_payment, locale en, attempts 0, token_version 1", r1.status === "awaiting_payment" && r1.locale === "en" && r1.attempts === 0 && r1.token_version === 1 && r1.attempts_floor === 0);
check("one delivery per order (unique order_id)", (await asErr("service_role", `insert into public.music_delivery_emails (order_id, recipient_email) values ($1, 'x@y.com')`, [o1]))?.code === "23505");
check("status is constrained", (await asErr("service_role", `update public.music_delivery_emails set status = 'nonsense' where order_id = $1`, [o1]))?.code === "23514");
check("locale is constrained", (await asErr("service_role", `update public.music_delivery_emails set locale = 'de' where order_id = $1`, [o1]))?.code === "23514");
check("attachment_mode is constrained", (await asErr("service_role", `update public.music_delivery_emails set attachment_mode = 'zip' where order_id = $1`, [o1]))?.code === "23514");
check("recipient_email is required", (await asErr("service_role", `insert into public.music_delivery_emails (order_id) values ($1)`, [await mkOrder()]))?.code === "23502");
check("order_id must reference a real order (foreign key)", (await asErr("service_role", `insert into public.music_delivery_emails (order_id, recipient_email) values (gen_random_uuid(), 'x@y.com')`))?.code === "23503");
await as("service_role", `update public.music_delivery_emails set token_hash = 'abc' where order_id = $1`, [o1]);
const o2 = await mkOrder(); await insertRow(o2);
check("a token hash can belong to only one delivery (partial unique index)", (await asErr("service_role", `update public.music_delivery_emails set token_hash = 'abc' where order_id = $1`, [o2]))?.code === "23505");
const o3 = await mkOrder(); await insertRow(o3);
check("many rows may have no token yet (NULLs do not collide)", (await asErr("service_role", `update public.music_delivery_emails set token_hash = null where order_id in ($1, $2)`, [o2, o3])) === null);
await db.exec(`delete from public.music_orders where id = '${o3}'`);
check("deleting an order removes its delivery row (cascade) and nothing else", (await db.query(`select count(*)::int n from public.music_delivery_emails where order_id = '${o3}'`)).rows[0].n === 0 && (await db.query(`select count(*)::int n from public.music_delivery_emails`)).rows[0].n === 2);

// ---------------------------------------------------------------------------------------------------------------
// 4. Atomic claim, retry timing, lease expiry
// ---------------------------------------------------------------------------------------------------------------
const claim = async (order, lease = 300) => (await as("service_role", `select * from claim_music_delivery($1, $2)`, [order, lease])).rows;
const row = async (order) => (await db.query(`select * from public.music_delivery_emails where order_id = $1`, [order])).rows[0];
const set = (order, assignments) => db.exec(`update public.music_delivery_emails set ${assignments} where order_id = '${order}'`);

const c = await mkOrder(); await insertRow(c);
check("claim: an awaiting_payment row is NEVER claimable, whatever the order says", (await claim(c)).length === 0 && (await row(c)).attempts === 0);
await set(c, `status = 'pending', next_attempt_at = now() - interval '1 second'`);
const won = await claim(c);
check("claim: a pending, due row is claimed by exactly one caller", won.length === 1 && won[0].status === "sending" && won[0].attempts === 1 && won[0].claimed_at !== null);
check("claim: a second claim while the lease is live gets nothing", (await claim(c)).length === 0 && (await row(c)).attempts === 1);
await set(c, `claimed_at = now() - interval '6 minutes'`);
const takeover = await claim(c);
check("claim: after the lease expires a replacement worker takes over (attempts 2)", takeover.length === 1 && takeover[0].attempts === 2);
check("claim: the dead worker's late write is fenced out (status='sending' AND attempts=1 matches nothing)", (await db.query(`update public.music_delivery_emails set status = 'sent' where order_id = '${c}' and status = 'sending' and attempts = 1 returning id`)).rows.length === 0);
check("claim: the live owner's fenced write succeeds (attempts=2)", (await db.query(`update public.music_delivery_emails set status = 'sent', sent_at = now() where order_id = '${c}' and status = 'sending' and attempts = 2 returning id`)).rows.length === 1);
check("claim: a sent row is not claimable", (await claim(c)).length === 0);

const f = await mkOrder(); await insertRow(f);
await set(f, `status = 'failed', next_attempt_at = now() + interval '10 minutes', attempts = 1`);
check("retry: a failed row is not claimable before its backoff has passed", (await claim(f)).length === 0);
await set(f, `next_attempt_at = now() - interval '1 second'`);
check("retry: once due, a failed row is claimed with attempts incremented", (await claim(f)).map((r) => r.attempts).join() === "2");
for (const st of ["abandoned", "skipped"]) {
  const x = await mkOrder(); await insertRow(x); await set(x, `status = '${st}', next_attempt_at = now() - interval '1 hour'`);
  check(`claim: a ${st} row is never claimed`, (await claim(x)).length === 0);
}
const unk = (await claim("00000000-0000-4000-8000-000000000000"));
check("claim: an unknown order yields no row (and no error)", unk.length === 0);

// Statement-level atomicity: many simultaneous claims, exactly one winner.
const race = await mkOrder(); await insertRow(race); await set(race, `status = 'pending', next_attempt_at = now() - interval '1 second'`);
const winners = (await Promise.all(Array.from({ length: 12 }, () => claim(race)))).filter((r) => r.length === 1);
check("claim: 12 simultaneous claims on one pending row produce exactly one winner", winners.length === 1 && (await row(race)).attempts === 1, `winners=${winners.length}`);

// ---------------------------------------------------------------------------------------------------------------
// 5. Resend restart
// ---------------------------------------------------------------------------------------------------------------
const restart = async (order, cooldown = 300) => (await as("service_role", `select * from restart_music_delivery($1, $2)`, [order, cooldown])).rows;
const s = await mkOrder(); await insertRow(s);
await set(s, `status = 'sent', attempts = 3, sent_at = now() - interval '1 minute', token_hash = 'oldhash', token_expires_at = now() + interval '1 day'`);
check("restart: refused inside the cooldown after the original send", (await restart(s)).length === 0);
await set(s, `sent_at = now() - interval '10 minutes'`);
const re = await restart(s);
check("restart: accepted after the cooldown -> pending, version bumped, resend counted", re.length === 1 && re[0].status === "pending" && re[0].token_version === 2 && re[0].resend_count === 1);
check("restart: the previous link is retired at once (token hash and expiry cleared)", re[0].token_hash === null && re[0].token_expires_at === null);
check("restart: attempts is NOT reset (claim fence stays monotonic); the new cycle floor = old attempts", re[0].attempts === 3 && re[0].attempts_floor === 3);
check("restart: a second restart straight after is refused (rate limit)", (await restart(s)).length === 0);
check("restart: the restarted row is claimable and its attempts keep rising (4)", (await claim(s)).map((r) => r.attempts).join() === "4");
for (const st of ["awaiting_payment", "pending", "sending", "skipped"]) {
  const x = await mkOrder(); await insertRow(x); await set(x, `status = '${st}', sent_at = null, last_resend_at = null`);
  check(`restart: refused for a ${st} row`, (await restart(x)).length === 0);
}
const ab = await mkOrder(); await insertRow(ab); await set(ab, `status = 'abandoned', attempts = 8, sent_at = null`);
check("restart: an abandoned delivery can be restarted by a fan resend", (await restart(ab)).length === 1);
const fl = await mkOrder(); await insertRow(fl); await set(fl, `status = 'failed', attempts = 2, sent_at = null`);
check("restart: a failed delivery can be restarted by a fan resend", (await restart(fl)).length === 1);

// ---------------------------------------------------------------------------------------------------------------
// 6. Existing data really is unaffected, and the documented rollback works
// ---------------------------------------------------------------------------------------------------------------
check("music_orders rows are untouched by every operation above except the intended deletes", (await db.query(`select count(*)::int n from public.music_orders`)).rows[0].n >= 8 && (await orderCols()) === orderColsBefore);
const rollback = sql.split("\n").filter((l) => /^--\s+drop /.test(l)).map((l) => l.replace(/^--\s+/, "")).join("\n");
check("the rollback block is present and drops exactly the three new objects", /drop function if exists restart_music_delivery/.test(rollback) && /drop function if exists claim_music_delivery/.test(rollback) && /drop table if exists music_delivery_emails/.test(rollback) && rollback.split("\n").length === 3);
let rbErr = null; try { await db.exec(rollback); } catch (e) { rbErr = e; }
check("the rollback executes cleanly and removes the feature", rbErr === null && (await db.query(`select count(*)::int n from pg_class where relname = 'music_delivery_emails'`)).rows[0].n === 0 && (await db.query(`select count(*)::int n from pg_proc where proname like '%music_delivery'`)).rows[0].n === 0, rbErr?.message);
check("after rollback the database matches its pre-migration shape", (await db.query(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r','v','S','i') order by 1`)).rows.map((r) => r.relname).join() === objectsBefore);

const failed = results.filter((x) => !x.pass);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
