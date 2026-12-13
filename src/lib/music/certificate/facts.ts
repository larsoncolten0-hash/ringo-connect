import { normalizeDeliveryEmail } from "@/lib/music/delivery/email";
import { supporterTier, type SupporterTier } from "./ranking";
import { displaySupporterName } from "./name";

// What an Appreciation Certificate may say, read ONLY from the database for a PAID order: nothing here comes from the browser. READ-ONLY: this module never writes, never touches payment
// state, delivery rows, files or the order itself.
//
// THE RANKING IS CUMULATIVE PER SONG. A supporter's level for a song is decided by the verified number of copies of THAT song this buyer has bought from this artist across ALL of their paid
// orders (including the order being delivered), never by the current order alone and never by other songs:
//   * a copy counts only when its order is recorded as paid by the existing server-side verification (music_orders.payment_status = 'paid') and has not been cancelled or refunded
//     (status 'cancelled' / 'refunded'); unpaid, pending and failed orders add nothing;
//   * the music order API sells a song one copy per row (the server prices every row from the catalogue and Fapshi's verified amount covers the order total), so a song's copies are the sum of the
//     quantities of that buyer's paid song rows for that track;
//   * different songs are ranked independently: buying song B never changes song A's level, and songs are never added together.
//
// WHO THE BUYER IS: the delivery email on the order (normalised: trimmed, lower-cased), within the same artist. It is server-held data, never a value the browser can supply for the ranking. It is the
// right key because the certificate is delivered TO that address: matching on it can only ever tell the mailbox owner about their own purchases. Someone typing another person's address at checkout
// receives nothing (the email goes to the address owner) and learns nothing. The phone number and the buyer's name are never read for this, and neither the address nor any other contact detail leaves this
// module: the result carries only the song, the count and the level.

export type CertificateFacts = {
  orderId: string;
  songId: string;
  songTitle: string;
  artistName: string;
  coverUrl: string | null;
  copies: number; // the buyer's verified cumulative copies of THIS song (all paid orders): what the level is based on, and what the certificate shows
  copiesThisOrder: number; // just this order, for reference
  tier: SupporterTier;
  supporterName: string | null; // null = anonymous
};

// Bounds the work (and the email size) for an unusually large order: the first songs in a stable order get a certificate.
export const MAX_CERTIFICATES_PER_ORDER = 6;

type Db = { from: (table: string) => any };

const missingColumn = (error: any) => !!error && (error.code === "42703" || /supporter_name/.test(String(error.message || "")));
const NOT_COUNTED_STATUSES = new Set(["cancelled", "refunded"]);
const countsAsSale = (row: { payment_status?: unknown; status?: unknown }) => row.payment_status === "paid" && !NOT_COUNTED_STATUSES.has(String(row.status ?? "").toLowerCase());
const copiesOf = (quantity: unknown) => (Number.isFinite(Number(quantity)) ? Math.max(1, Math.floor(Number(quantity))) : 1);

/** ILIKE pattern that matches exactly this text (an underscore or percent sign in an address must not act as a wildcard). */
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const chunk = <T,>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

/**
 * The buyer's cumulative verified copies per song (for the given tracks) across all of their paid, uncancelled orders with this artist. Returns null if it cannot be established
 * (no usable address, or a database error): the caller then falls back to the order being delivered, so a problem here can lower a level but never blocks the certificate or the email.
 */
async function cumulativeCopies(db: Db, order: { id: string; profile_id: string; customer_email?: unknown }, trackIds: string[]): Promise<Map<string, number> | null> {
  const email = normalizeDeliveryEmail(order.customer_email);
  if (!email) return null;

  const { data: orders, error } = await db
    .from("music_orders")
    .select("id, status, payment_status, customer_email")
    .eq("profile_id", order.profile_id)
    .eq("payment_status", "paid")
    .ilike("customer_email", escapeLike(email))
    .limit(1000);
  if (error || !orders) return null;

  // the database match is case-insensitive; the exact identity check is done here, on the normalised address
  const ids = new Set<string>([order.id]);
  for (const o of orders as any[]) if (countsAsSale(o) && normalizeDeliveryEmail(o.customer_email) === email) ids.add(o.id);

  const totals = new Map<string, number>();
  for (const batch of chunk([...ids], 100)) {
    const { data: rows, error: itemsError } = await db
      .from("music_order_items")
      .select("order_id, track_id, quantity")
      .eq("item_type", "song")
      .in("order_id", batch)
      .in("track_id", trackIds);
    if (itemsError || !rows) return null;
    for (const r of rows as any[]) if (r.track_id) totals.set(r.track_id, (totals.get(r.track_id) ?? 0) + copiesOf(r.quantity));
  }
  return totals;
}

/** Certificate facts for a paid order; [] for an unpaid / cancelled / unknown order or one with no song. Database errors propagate to the (guarded) caller. */
export async function loadCertificateFacts(db: Db, orderId: string): Promise<CertificateFacts[]> {
  let { data: order, error } = await db
    .from("music_orders")
    .select("id, profile_id, payment_status, status, customer_email, supporter_name, profiles(name, username)")
    .eq("id", orderId)
    .maybeSingle();
  if (error && missingColumn(error)) {
    // the supporter_name migration has not been applied yet: certificates still work, anonymously
    ({ data: order, error } = await db.from("music_orders").select("id, profile_id, payment_status, status, customer_email, profiles(name, username)").eq("id", orderId).maybeSingle());
  }
  if (error || !order) return [];
  // The payment must be recorded as paid by the existing server-side verification. (processDelivery already refuses an unpaid order before it sends anything; this is the same rule again.)
  if (!countsAsSale(order)) return [];

  const { data: rows, error: itemsError } = await db
    .from("music_order_items")
    .select("id, item_type, track_id, quantity, created_at")
    .eq("order_id", orderId)
    .eq("item_type", "song");
  if (itemsError || !rows || rows.length === 0) return [];

  const thisOrder = new Map<string, { copies: number; first: string }>();
  for (const r of rows as any[]) {
    if (!r.track_id) continue;
    const q = copiesOf(r.quantity);
    const cur = thisOrder.get(r.track_id);
    const created = String(r.created_at ?? "");
    if (cur) {
      cur.copies += q;
      if (created && created < cur.first) cur.first = created;
    } else thisOrder.set(r.track_id, { copies: q, first: created });
  }
  if (thisOrder.size === 0) return [];

  const { data: tracks, error: tracksError } = await db.from("tracks").select("id, title, cover_image_url, profile_id").in("id", [...thisOrder.keys()]);
  if (tracksError || !tracks) return [];

  // only this artist's own songs get a certificate (the same entitlement rule the MP3 delivery uses)
  const own = (tracks as any[]).filter((t) => t.profile_id === order.profile_id && t.title);
  if (own.length === 0) return [];
  let cumulative: Map<string, number> | null = null;
  try {
    cumulative = await cumulativeCopies(db, order, own.map((t) => t.id));
  } catch (err) {
    console.error(`music certificate: cumulative copies unavailable for order ${orderId}; using this order only:`, (err as Error)?.message || err);
  }

  const profile = Array.isArray(order.profiles) ? order.profiles[0] : order.profiles;
  const artistName = String(profile?.name || profile?.username || "").trim();
  if (!artistName) return [];
  const supporterName = displaySupporterName((order as any).supporter_name ?? null);

  const facts: CertificateFacts[] = [];
  for (const t of own) {
    const agg = thisOrder.get(t.id);
    if (!agg) continue;
    // never fewer than this order's own verified rows, whatever the lookup returned
    const copies = Math.max(agg.copies, cumulative?.get(t.id) ?? 0);
    const tier = supporterTier(copies);
    if (!tier) continue;
    facts.push({ orderId, songId: t.id, songTitle: String(t.title), artistName, coverUrl: t.cover_image_url ? String(t.cover_image_url) : null, copies, copiesThisOrder: agg.copies, tier, supporterName });
  }
  // a stable order, so a retry builds the identical set of attachments
  const first = (id: string) => thisOrder.get(id)?.first ?? "";
  facts.sort((a, b) => (first(a.songId) < first(b.songId) ? -1 : first(a.songId) > first(b.songId) ? 1 : a.songId < b.songId ? -1 : a.songId > b.songId ? 1 : 0));
  return facts.slice(0, MAX_CERTIFICATES_PER_ORDER);
}
