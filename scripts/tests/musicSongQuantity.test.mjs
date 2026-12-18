// Audit of the song-quantity approach: "N copies" = N song lines in ONE order request, because the server sells a song one copy per line.
// The REAL POST /api/music/orders handler and the REAL delivery loadOrder run here against an in-memory database (only I/O is faked), to prove for
// quantity 1, 3 and a hostile client: the stored total is server-priced, the amount Fapshi would be charged equals it and binds to the order, there is
// exactly one order and one delivery row, and the email carries the song exactly once. Nothing in the payment backend or database is changed.
//   Run:  node scripts/tests/musicSongQuantity.test.mjs
import fs from "fs";
import path from "path";
import assert from "assert";
import vm from "vm";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const SRC = path.join(fileURLToPath(new URL("../../", import.meta.url)), "src");
const jiti = require("jiti")(import.meta.url, { alias: { "@": SRC }, interopDefault: true, cache: false });
const { transform } = require("sucrase");

// ---- a tiny in-memory Supabase-like client (just the calls the order route and delivery loader make)
function makeDb(seed) {
  const t = JSON.parse(JSON.stringify(seed));
  let n = 0;
  const from = (name) => {
    t[name] ||= [];
    let rows = t[name], filters = [], mode = "select", payload = null, one = false;
    const q = {
      select() { return q; }, order() { return q; }, limit() { return q; },
      eq(c, v) { filters.push((r) => r[c] === v); return q; },
      in(c, vs) { filters.push((r) => vs.includes(r[c])); return q; },
      or() { return q; },
      insert(p) { mode = "insert"; payload = p; return q; },
      upsert(p) { mode = "insert"; payload = p; return q; },
      update(p) { mode = "update"; payload = p; return q; },
      maybeSingle() { one = true; return q; }, single() { one = true; return q; },
      then(res, rej) {
        try {
          let out;
          if (mode === "insert") {
            const list = (Array.isArray(payload) ? payload : [payload]).map((r) => ({ id: `${name}-${++n}`, order_number: n, ...r }));
            t[name].push(...list); out = list;
          } else if (mode === "update") { out = rows.filter((r) => filters.every((f) => f(r))); out.forEach((r) => Object.assign(r, payload)); }
          else out = rows.filter((r) => filters.every((f) => f(r)));
          res({ data: one ? out[0] ?? null : out, error: null });
        } catch (e) { rej?.(e); }
      },
    };
    return q;
  };
  return { t, client: { from, rpc: async () => ({ data: null, error: null }) } };
}

const profile = { id: "p1", user_id: "u1", published: true, currency: "XAF", name: "Aya Nova", username: "aya", categories: ["music_entertainment"], category: "music_entertainment" };
const track = { id: "tr1", profile_id: "p1", title: "Midnight Drive", price: 1500, available: true, release_id: null, artist_name: "Aya Nova", protected_audio_path: "a/b.mp3", download_enabled: true, sort_order: 0 };
const NextResponse = { json: (body, init) => ({ body, status: init?.status ?? 200 }) };

function loadRoute(client, captured) {
  const code = transform(fs.readFileSync(path.join(SRC, "app/api/music/orders/route.ts"), "utf8"), { transforms: ["typescript", "imports"] }).code;
  const shims = {
    "@/lib/supabase/server": { createAdminClient: () => client },
    "@/lib/categories": { profileHasCategory: () => true },
    "@/lib/push/withBell": { sendPushAndBellToUser: async () => {} },
    "@/lib/customer/orderLinks": { linkOrderToSessionCustomer: async () => {} },
    "@/lib/notificationLinks": { dashboardMusicOrderLink: (id) => `/o/${id}` },
    "@/lib/music/delivery/email": jiti(path.join(SRC, "lib/music/delivery/email.ts")),
    "@/lib/music/delivery/deps": { buildDeliveryDeps: () => ({}) },
    "@/lib/music/delivery/engine": { registerDeliveryAtCheckout: async (_d, orderId, email) => { captured.delivery.push({ orderId, email }); } },
    "@/lib/music/access/deps": { buildAccessDeps: () => ({}) },
    "@/lib/music/access/engine": { createCheckoutAccess: async () => "key" },
    "next/server": { NextResponse },
  };
  const mod = { exports: {} };
  vm.runInThisContext(`(function(require, module, exports){${code}\n})`)((id) => shims[id] ?? require(id), mod, mod.exports);
  return mod.exports.POST;
}

const bind = jiti(path.join(SRC, "lib/musicOrderPaymentBinding.ts"));
let passed = 0; const failures = [];
const test = async (name, fn) => { try { await fn(); passed++; } catch (e) { failures.push(`${name}\n    ${String(e.message).split("\n").join("\n    ")}`); } };

async function place(copies, extra = {}) {
  const db = makeDb({ profiles: [profile], tracks: [track] });
  const captured = { delivery: [] };
  const POST = loadRoute(db.client, captured);
  const body = { profile_id: "p1", customer_name: "Buyer", customer_phone: "670000000", customer_email: "buyer@example.com", locale: "en",
    items: Array.from({ length: copies }, () => ({ item_type: "song", id: "tr1", quantity: 1 })), ...extra };
  const res = await POST(new Request("http://x/api/music/orders", { method: "POST", body: JSON.stringify(body) }));
  return { db, captured, res };
}

for (const copies of [1, 3, 10]) {
  await test(`${copies} cop${copies === 1 ? "y" : "ies"}: one order, server-priced total = ${copies} x 1500, one delivery registration, charge amount binds to the order`, async () => {
    const { db, captured, res } = await place(copies);
    assert.equal(res.status, 200);
    assert.equal(db.t.music_orders.length, 1, "exactly one order");
    const order = db.t.music_orders[0];
    assert.equal(order.total, 1500 * copies); assert.equal(order.subtotal, 1500 * copies);
    const items = db.t.music_order_items;
    assert.equal(items.length, copies); assert.ok(items.every((i) => i.quantity === 1 && i.line_total === 1500 && i.price_snapshot === 1500 && i.order_id === order.id));
    assert.equal(items.reduce((s, i) => s + i.line_total, 0), order.total, "line totals add up to the stored total");
    assert.equal(captured.delivery.length, 1, "one delivery registration for the one order");
    // what the pay route sends to Fapshi, and what the verifier requires back
    const amount = Math.round(Number(order.total));
    assert.equal(amount, 1500 * copies);
    assert.equal(bind.fapshiTxMatchesMusicOrder({ externalId: bind.musicOrderExternalId(order.id), amount }, order), true);
    assert.equal(bind.fapshiTxMatchesMusicOrder({ externalId: bind.musicOrderExternalId(order.id), amount: 1500 }, order), copies === 1, "a 1-copy payment never settles a bigger order");
  });
}
await test("a hostile client cannot choose the price: a client amount/quantity/total on song lines is ignored", async () => {
  const { db } = await place(2, { total: 1, items: [{ item_type: "song", id: "tr1", quantity: 500, amount: 1, price: 1 }, { item_type: "song", id: "tr1", quantity: 0, amount: 1 }] });
  assert.equal(db.t.music_orders[0].total, 3000); assert.ok(db.t.music_order_items.every((i) => i.quantity === 1 && i.price_snapshot === 1500));
});
await test("email required for a song order, before anything is created", async () => {
  const { db, res } = await place(3, { customer_email: "" });
  assert.equal(res.status, 400); assert.equal(res.body.code, "email_required"); assert.equal(db.t.music_orders?.length ?? 0, 0);
});
await test("delivery: the real loadOrder sends the song exactly once however many copies were bought", async () => {
  const { db } = await place(3);
  const orderId = db.t.music_orders[0].id;
  db.t.music_orders[0].payment_status = "paid"; db.t.music_orders[0].customer_email = "buyer@example.com"; db.t.music_orders[0].profiles = profile;
  db.t.music_orders[0].music_order_items = db.t.music_order_items;
  const code = transform(fs.readFileSync(path.join(SRC, "lib/music/delivery/deps.ts"), "utf8"), { transforms: ["typescript", "imports"] }).code;
  const mod = { exports: {} };
  vm.runInThisContext(`(function(require, module, exports){${code}\n})`)((id) => (id.startsWith("@/") ? jiti(path.join(SRC, id.slice(2))) : id.startsWith(".") ? jiti(path.join(SRC, "lib/music/delivery", id)) : require(id)), mod, mod.exports);
  const deps = mod.exports.buildDeliveryDeps(db.client);
  const order = await deps.store.loadOrder(orderId);
  assert.equal(order.tracks.length, 1, "one attachment / one track in the email"); assert.equal(order.tracks[0].id, "tr1");
});
await test("source facts the proof relies on: pay amount = stored total, one Fapshi reference per order, access check tolerates repeated rows", () => {
  // The pay route is a thin wrapper now; the amount and the per-attempt externalId are set in src/lib/music/pay/start.ts.
  const pay = fs.readFileSync(path.join(SRC, "lib/music/pay/start.ts"), "utf8");
  assert.match(pay, /const amount = Math\.round\(Number\(order\.total\)\)/); assert.match(pay, /externalId = musicOrderAttemptExternalId\(orderId, /);
  assert.match(fs.readFileSync(path.join(SRC, "app/api/music/tracks/[id]/audio/route.ts"), "utf8"), /\(items \|\| \[\]\)\.some\(/);
  assert.match(fs.readFileSync(path.join(SRC, "lib/musicOrderPayment.ts"), "utf8"), /unique|ignored on the unique\(order_id\)|music_sale_earnings/);
});

console.log(`\nmusicSongQuantity: ${passed} passed, ${failures.length} failed`);
if (failures.length) { console.log("\nFAILURES:\n" + failures.map((f) => " - " + f).join("\n")); process.exit(1); }
