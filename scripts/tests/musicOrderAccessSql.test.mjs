// The music order-access migration (supabase/migrations/2026-12-13_music_order_access.sql) executed VERBATIM against in-memory PostgreSQL (PGlite, a real
// PostgreSQL engine in WASM). Nothing here connects to Supabase or any real database, never reads .env.local, and the migration is only ever applied to a
// scratch in-memory database.
//
// Stand-ins: the Supabase roles (anon, authenticated, service_role with BYPASSRLS) and Supabase's DEFAULT PRIVILEGES (new public tables / functions are granted
// to those roles, as the live project does), plus a one-column music_orders table for the foreign keys.
// Not covered (PGlite is one connection): true multi-session lock contention. Statement-level atomicity is still exercised by firing concurrent calls.
//   Run:  node scripts/tests/musicOrderAccessSql.test.mjs
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const sql = fs.readFileSync(path.join(REPO, "supabase/migrations/2026-12-13_music_order_access.sql"), "utf8").replace(/\r\n/g, "\n");
const { PGlite } = await import(process.env.PGLITE_ENTRY || "@electric-sql/pglite");

const results = [];
const check = (name, cond, detail = "") => { results.push({ name, pass: !!cond }); if (!cond) console.log("  FAIL:", name, "|", detail); };

const db = new PGlite();
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  create table public.music_orders (id uuid primary key default gen_random_uuid());
`);
const rels = async () => (await db.query(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r','v','S','i') order by 1`)).rows.map((r) => r.relname);
const relsBefore = await rels();
const as = async (role, text, params = []) => { await db.exec(`set role ${role}`); try { return await db.query(text, params); } finally { await db.exec("reset role"); } };
const asErr = async (role, text, params = []) => { try { await as(role, text, params); return null; } catch (e) { return e; } };
const hex = (c) => c.repeat(64);
const mkOrder = async () => (await db.query(`insert into public.music_orders default values returning id`)).rows[0].id;

// ------------------------------------------------------------------------------------------------ 1. applies, idempotent, additive
let err = null; try { await db.exec(sql); } catch (e) { err = e; }
check("migration executes without error", err === null, err?.message);
let again = null; try { await db.exec(sql); } catch (e) { again = e; }
check("migration is idempotent", again === null, again?.message);
const after = await rels();
check("the only new relations are the two tables and their indexes/constraints", after.filter((r) => !relsBefore.includes(r)).sort().join() === "music_order_access,music_order_access_keys,music_order_access_keys_key_hash_key,music_order_access_keys_order_idx,music_order_access_keys_pkey,music_order_access_pkey", after.join());
check("the existing table is untouched", (await db.query(`select column_name from information_schema.columns where table_name = 'music_orders'`)).rows.map((r) => r.column_name).join() === "id");
check("no policy or trigger was created anywhere", (await db.query(`select count(*)::int n from pg_policies`)).rows[0].n === 0 && (await db.query(`select count(*)::int n from pg_trigger where not tgisinternal`)).rows[0].n === 0);
check("exactly two functions were created", (await db.query(`select count(*)::int n from pg_proc where pronamespace = 'public'::regnamespace`)).rows[0].n === 2);
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
check("no statement deletes or rewrites existing data or objects", !/\b(drop|truncate)\b/i.test(code) && !/delete\s+from/i.test(code) && !/alter\s+table/i.test(code.replace(/alter table music_order_access(_keys)? enable row level security/g, "")));

// ------------------------------------------------------------------------------------------------ 2. RLS, privileges, function hygiene
for (const t of ["music_order_access", "music_order_access_keys"]) {
  check(`${t}: RLS enabled, no policy`, (await db.query(`select relrowsecurity from pg_class where relname = '${t}'`)).rows[0].relrowsecurity === true && (await db.query(`select count(*)::int n from pg_policies where tablename = '${t}'`)).rows[0].n === 0);
  for (const role of ["anon", "authenticated"]) {
    const has = [];
    for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) if ((await db.query(`select has_table_privilege('${role}', 'public.${t}', '${p}') ok`)).rows[0].ok) has.push(p);
    check(`${t}: ${role} has no privilege`, has.length === 0, has.join());
  }
  check(`${t}: PUBLIC has no privilege`, (await db.query(`select count(*)::int n from information_schema.role_table_grants where table_name = '${t}' and grantee = 'PUBLIC'`)).rows[0].n === 0);
}
const privs = async (t) => { const out = []; for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) if ((await db.query(`select has_table_privilege('service_role', 'public.${t}', '${p}') ok`)).rows[0].ok) out.push(p); return out.join(); };
check("music_order_access: service_role has exactly SELECT, INSERT", (await privs("music_order_access")) === "SELECT,INSERT", await privs("music_order_access"));
check("music_order_access_keys: service_role has exactly SELECT, INSERT, UPDATE (no delete, no truncate)", (await privs("music_order_access_keys")) === "SELECT,INSERT,UPDATE", await privs("music_order_access_keys"));
for (const fn of ["request_music_order_unlock(uuid, text, timestamptz, int, int)", "redeem_music_order_unlock(uuid, text, text, timestamptz)"]) {
  const ex = async (role) => (await db.query(`select has_function_privilege('${role}', 'public.${fn}', 'EXECUTE') ok`)).rows[0].ok;
  check(`${fn.split("(")[0]}: executable by service_role only`, !(await ex("anon")) && !(await ex("authenticated")) && (await ex("service_role")) && (await db.query(`select count(*)::int n from pg_proc p, lateral aclexplode(p.proacl) a where p.proname = '${fn.split("(")[0]}' and a.grantee = 0`)).rows[0].n === 0);
}
const procs = (await db.query(`select proname, prosecdef, proconfig from pg_proc where pronamespace = 'public'::regnamespace`)).rows;
check("both functions are SECURITY INVOKER (no definer escalation) and pin search_path", procs.every((p) => p.prosecdef === false && (p.proconfig || []).some((c) => /^search_path=/.test(c))), JSON.stringify(procs));
check("anon reading a table / calling a function is refused (42501)", (await asErr("anon", `select * from music_order_access_keys`))?.code === "42501" && (await asErr("authenticated", `select request_music_order_unlock(gen_random_uuid(), '${hex("a")}', now())`))?.code === "42501");

// ------------------------------------------------------------------------------------------------ 3. constraints
const o = await mkOrder();
const addKey = (order, kind, h, extra = "") => as("service_role", `insert into music_order_access_keys (order_id, kind, key_hash, expires_at ${extra ? "," + extra.cols : ""}) values ($1, $2, $3, now() + interval '1 day' ${extra ? "," + extra.vals : ""}) returning *`, [order, kind, h]);
check("service_role can insert a key", (await addKey(o, "checkout", hex("1"))).rows.length === 1);
check("a key hash is unique", (await asErr("service_role", `insert into music_order_access_keys (order_id, kind, key_hash, expires_at) values ($1, 'email', $2, now())`, [o, hex("1")]))?.code === "23505");
check("a key hash must be 64 hex characters (a plaintext key can never be stored by mistake)", (await asErr("service_role", `insert into music_order_access_keys (order_id, kind, key_hash, expires_at) values ($1, 'email', 'plain-text-key', now())`, [o]))?.code === "23514");
check("kind is constrained", (await asErr("service_role", `insert into music_order_access_keys (order_id, kind, key_hash, expires_at) values ($1, 'admin', $2, now())`, [o, hex("2")]))?.code === "23514");
check("a key must belong to a real order", (await asErr("service_role", `insert into music_order_access_keys (order_id, kind, key_hash, expires_at) values (gen_random_uuid(), 'email', $1, now())`, [hex("3")]))?.code === "23503");
check("service_role cannot delete keys", (await asErr("service_role", `delete from music_order_access_keys`))?.code === "42501");
check("one enforcement row per order", (await as("service_role", `insert into music_order_access (order_id) values ($1) returning *`, [o])).rows.length === 1 && (await asErr("service_role", `insert into music_order_access (order_id) values ($1)`, [o]))?.code === "23505");
const gone = await mkOrder(); await addKey(gone, "email", hex("4")); await as("service_role", `insert into music_order_access (order_id) values ($1)`, [gone]);
await db.exec(`delete from public.music_orders where id = '${gone}'`);
check("deleting an order removes its access rows (cascade) and nothing else", (await db.query(`select count(*)::int n from music_order_access_keys where order_id = '${gone}'`)).rows[0].n === 0 && (await db.query(`select count(*)::int n from music_order_access where order_id = '${gone}'`)).rows[0].n === 0 && (await db.query(`select count(*)::int n from music_order_access_keys where order_id = '${o}'`)).rows[0].n === 1);

// ------------------------------------------------------------------------------------------------ 4. rate-limited unlock request
const reqUnlock = async (order, h, min = 300, max = 5) => (await as("service_role", `select request_music_order_unlock($1, $2, now() + interval '15 minutes', $3, $4) as ok`, [order, h, min, max])).rows[0].ok;
const U = await mkOrder();
check("unlock request: the first is accepted", (await reqUnlock(U, hex("a"))) === true);
check("unlock request: a second inside 5 minutes is refused and records nothing", (await reqUnlock(U, hex("b"))) === false && (await db.query(`select count(*)::int n from music_order_access_keys where order_id = '${U}' and kind = 'unlock'`)).rows[0].n === 1);
await db.exec(`update music_order_access_keys set created_at = now() - interval '10 minutes' where order_id = '${U}'`);
check("unlock request: after the interval a new one is accepted", (await reqUnlock(U, hex("c"))) === true);
check("unlock request: the previous UNUSED link was retired by the newer request", (await db.query(`select revoked_at from music_order_access_keys where key_hash = '${hex("a")}'`)).rows[0].revoked_at !== null);
let accepted = 2;
for (let i = 0; i < 8; i++) { await db.exec(`update music_order_access_keys set created_at = now() - interval '${10 + i} minutes' where order_id = '${U}' and kind = 'unlock'`); if (await reqUnlock(U, "d".repeat(63) + String(i))) accepted++; }
check("unlock request: at most 5 per 24 hours per order", accepted === 5 && (await db.query(`select count(*)::int n from music_order_access_keys where order_id = '${U}' and kind = 'unlock'`)).rows[0].n === 5, String(accepted));
const race = await mkOrder();
const wins = (await Promise.all(Array.from({ length: 10 }, (_, i) => reqUnlock(race, hex(String(i)))))).filter(Boolean).length;
check("unlock request: 10 simultaneous requests for one order are serialised to exactly one acceptance", wins === 1, String(wins));

// ------------------------------------------------------------------------------------------------ 5. single-use redemption
const redeem = async (order, h, nh, exp = "now() + interval '90 days'") => (await as("service_role", `select redeem_music_order_unlock($1, $2, $3, ${exp}) as ok`, [order, h, nh])).rows[0].ok;
const Rd = await mkOrder();
await addKey(Rd, "checkout", hex("e")); await addKey(Rd, "email", hex("f")); await addKey(Rd, "recovery", hex("9"));
await reqUnlock(Rd, hex("7"));
check("redeem: an unknown token is refused", (await redeem(Rd, hex("0"), hex("8"))) === false);
check("redeem: a token for ANOTHER order is refused and is NOT consumed", (await redeem(await mkOrder(), hex("7"), hex("8"))) === false && (await db.query(`select used_at from music_order_access_keys where key_hash = '${hex("7")}'`)).rows[0].used_at === null);
check("redeem: before redeeming, the order is not enforced and older keys are active", (await db.query(`select count(*)::int n from music_order_access where order_id = '${Rd}'`)).rows[0].n === 0 && (await db.query(`select count(*)::int n from music_order_access_keys where order_id = '${Rd}' and revoked_at is null and kind <> 'unlock'`)).rows[0].n === 3);
check("redeem: a valid token is accepted", (await redeem(Rd, hex("7"), hex("8"))) === true);
check("redeem: the order is now enforced", (await db.query(`select count(*)::int n from music_order_access where order_id = '${Rd}'`)).rows[0].n === 1);
check("redeem: every older checkout/email/recovery key was retired", (await db.query(`select count(*)::int n from music_order_access_keys where order_id = '${Rd}' and kind in ('checkout','email','recovery') and revoked_at is null and key_hash <> '${hex("8")}'`)).rows[0].n === 0);
check("redeem: exactly one new active recovery key exists, hashed as given", (await db.query(`select kind, revoked_at from music_order_access_keys where key_hash = '${hex("8")}'`)).rows.map((r) => `${r.kind}:${r.revoked_at}`).join() === "recovery:null");
check("redeem: the token is single use", (await redeem(Rd, hex("7"), hex("6"))) === false && (await db.query(`select count(*)::int n from music_order_access_keys where key_hash = '${hex("6")}'`)).rows[0].n === 0);
const Ex = await mkOrder(); await reqUnlock(Ex, hex("5")); await db.exec(`update music_order_access_keys set expires_at = now() - interval '1 second' where key_hash = '${hex("5")}'`);
check("redeem: an expired token is refused", (await redeem(Ex, hex("5"), hex("4"))) === false);
const Rv = await mkOrder(); await reqUnlock(Rv, hex("3")); await db.exec(`update music_order_access_keys set revoked_at = now() where key_hash = '${hex("3")}'`);
check("redeem: a revoked token is refused", (await redeem(Rv, hex("3"), hex("2"))) === false);
check("redeem: a checkout/email/recovery key can never be used AS an unlock token", (await redeem(Rd, hex("8"), hex("c"))) === false);
const raced = await mkOrder(); await reqUnlock(raced, hex("b"));
const red = (await Promise.all(Array.from({ length: 8 }, (_, i) => redeem(raced, hex("b"), "e".repeat(63) + String(i))))).filter(Boolean).length;
check("redeem: 8 simultaneous redemptions of one token produce exactly one success and one recovery key", red === 1 && (await db.query(`select count(*)::int n from music_order_access_keys where order_id = '${raced}' and kind = 'recovery'`)).rows[0].n === 1, String(red));

// ------------------------------------------------------------------------------------------------ 6. rollback
const rollback = sql.split("\n").filter((l) => /^--\s+drop /.test(l)).map((l) => l.replace(/^--\s+/, "")).join("\n");
check("rollback block drops exactly the four new objects", rollback.split("\n").length === 4);
let rb = null; try { await db.exec(rollback); } catch (e) { rb = e; }
check("rollback executes and restores the pre-migration shape", rb === null && (await rels()).join() === relsBefore.join() && (await db.query(`select count(*)::int n from pg_proc where pronamespace = 'public'::regnamespace`)).rows[0].n === 0, rb?.message);

// ------------------------------------------------------------------------------------------------ 7. the whole plan, in order, together
const deliverySql = fs.readFileSync(path.join(REPO, "supabase/migrations/2026-12-12_music_delivery_emails.sql"), "utf8").split("\r\n").join("\n");
let planErr = null;
try { await db.exec(deliverySql); await db.exec(sql); await db.exec(deliverySql); await db.exec(sql); } catch (e) { planErr = e; }
check("both migrations apply in the planned order, together, and re-run safely", planErr === null, planErr?.message);
check("the plan creates exactly 3 tables and 4 functions and nothing else of ours", (await rels()).filter((r) => /^music_(delivery|order_access)/.test(r) && !/_(pkey|key|idx)$/.test(r)).sort().join() === "music_delivery_emails,music_order_access,music_order_access_keys" && (await db.query(`select count(*)::int n from pg_proc where pronamespace = 'public'::regnamespace`)).rows[0].n === 4);
// PostgREST matches rpc() arguments to the function's parameter NAMES: the application must send exactly those.
const sig = Object.fromEntries((await db.query(`select proname, proargnames from pg_proc where pronamespace = 'public'::regnamespace`)).rows.map((r) => [r.proname, r.proargnames]));
const src = (f) => fs.readFileSync(path.join(REPO, f), "utf8");
const argsOf = (text, fn) => { const m = new RegExp(String.raw`rpc\("${fn}",\s*\{([^}]*)\}`).exec(text); return m ? [...m[1].matchAll(/(p_[a-z_]+)\s*:/g)].map((x) => x[1]).sort().join() : null; };
const accessDeps = src("src/lib/music/access/deps.ts"), deliveryDeps = src("src/lib/music/delivery/deps.ts");
for (const [fn, text] of [["request_music_order_unlock", accessDeps], ["redeem_music_order_unlock", accessDeps], ["claim_music_delivery", deliveryDeps], ["restart_music_delivery", deliveryDeps]]) {
  check(`${fn}: the application sends exactly the SQL parameter names`, argsOf(text, fn) === [...sig[fn]].sort().join(), `${argsOf(text, fn)} vs ${sig[fn]}`);
}
// No other migration in the repository already defines any of our objects.
const names = ["music_delivery_emails", "music_order_access", "music_order_access_keys", "claim_music_delivery", "restart_music_delivery", "request_music_order_unlock", "redeem_music_order_unlock"];
const others = fs.readdirSync(path.join(REPO, "supabase")).flatMap((d) => (fs.statSync(path.join(REPO, "supabase", d)).isDirectory() ? fs.readdirSync(path.join(REPO, "supabase", d)).map((f) => `supabase/${d}/${f}`) : []))
  .concat(fs.existsSync(path.join(REPO, "supabase/schema.sql")) ? ["supabase/schema.sql"] : [])
  .filter((f) => /\.sql$/.test(f) && !/2026-12-1[23]_music_(delivery_emails|order_access)/.test(f));
const clashes = others.filter((f) => names.some((n) => new RegExp(String.raw`(create\s+(or\s+replace\s+)?(table|function)(\s+if\s+not\s+exists)?\s+(public\.)?${n}\b)`, "i").test(src(f))));
check("no other migration or schema file in the repository defines any of these tables or functions", clashes.length === 0, clashes.join());

const failed = results.filter((x) => !x.pass);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
