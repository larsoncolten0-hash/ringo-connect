import { createAdminClient } from "@/lib/supabase/server";
import { sendEmail } from "@/lib/email/provider";
import { fapshiGetStatus } from "@/lib/fapshi";
import { fapshiTxMatchesMusicOrder } from "@/lib/musicOrderPaymentBinding";
import { deliveryTokenSecret } from "./token";
import type { DeliveryDeps, DeliveryOrder, DeliveryRow, DeliveryStore, DeliveryTrack } from "./engine";

// Production wiring for the delivery engine (see engine.ts). Server-only: it uses the service-role client, which
// is the ONLY identity allowed to touch music_delivery_emails (RLS on, no policies).
//
// Every method degrades to "nothing found / nothing done" rather than throwing when the table does not exist yet
// (migration pending), so shipping this code before the migration is applied cannot break checkout or payment
// confirmation — delivery simply stays dormant until the table exists.

type Admin = ReturnType<typeof createAdminClient>;

const COLUMNS = "id, order_id, recipient_email, locale, status, attempts, attempts_floor, next_attempt_at, token_version, token_expires_at, sent_at";
const BUCKET = "protected-audio";

function warn(op: string, error: { message?: string } | null | undefined) {
  if (error) console.error(`music delivery store ${op} failed:`, error.message);
}

export function buildDeliveryStore(admin: Admin = createAdminClient()): DeliveryStore {
  const db = admin as any;
  return {
    async getRow(orderId) {
      const { data, error } = await db.from("music_delivery_emails").select(COLUMNS).eq("order_id", orderId).maybeSingle();
      warn("getRow", error);
      return (data as DeliveryRow | null) ?? null;
    },

    async insertAwaiting(orderId, email, locale) {
      // ignoreDuplicates: a second insert for the same order is a no-op (unique(order_id)), never an overwrite.
      const { error } = await db
        .from("music_delivery_emails")
        .upsert({ order_id: orderId, recipient_email: email, locale, status: "awaiting_payment" }, { onConflict: "order_id", ignoreDuplicates: true });
      warn("insertAwaiting", error);
    },

    async activate(orderId) {
      const { error } = await db
        .from("music_delivery_emails")
        // Backdated a second so the claim's database-clock comparison (next_attempt_at <= now()) can never lose to clock skew.
        .update({ status: "pending", next_attempt_at: new Date(Date.now() - 1000).toISOString(), updated_at: new Date().toISOString() })
        .eq("order_id", orderId)
        .eq("status", "awaiting_payment");
      warn("activate", error);
    },

    async deferVerification(orderId, until) {
      const { error } = await db
        .from("music_delivery_emails")
        .update({ next_attempt_at: until, updated_at: new Date().toISOString() })
        .eq("order_id", orderId)
        .eq("status", "awaiting_payment");
      warn("deferVerification", error);
    },

    async claim(orderId, leaseSeconds) {
      const { data, error } = await db.rpc("claim_music_delivery", { p_order_id: orderId, p_lease_seconds: leaseSeconds });
      warn("claim", error);
      return Array.isArray(data) && data.length > 0 ? (data[0] as DeliveryRow) : null;
    },

    async restart(orderId, cooldownSeconds) {
      const { data, error } = await db.rpc("restart_music_delivery", { p_order_id: orderId, p_cooldown_seconds: cooldownSeconds });
      warn("restart", error);
      return Array.isArray(data) && data.length > 0 ? (data[0] as DeliveryRow) : null;
    },

    async setToken(rowId, tokenHash, expiresAt) {
      const { error } = await db
        .from("music_delivery_emails")
        .update({ token_hash: tokenHash, token_expires_at: expiresAt, updated_at: new Date().toISOString() })
        .eq("id", rowId);
      if (error) throw new Error(`setToken: ${error.message}`);
    },

    async complete(row, result) {
      // Fenced on the claim: only the worker that still owns this attempt may record the outcome.
      const { data, error } = await db
        .from("music_delivery_emails")
        .update({
          status: "sent",
          sent_at: new Date().toISOString(),
          attachment_mode: result.mode,
          provider_message_id: result.messageId,
          last_error: result.note ?? null,
          claimed_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", row.id)
        .eq("status", "sending")
        .eq("attempts", row.attempts)
        .select("id");
      warn("complete", error);
      return (data?.length ?? 0) > 0;
    },

    async release(row, result) {
      const { error } = await db
        .from("music_delivery_emails")
        .update({
          status: result.status,
          attempts: result.refundAttempt ? Math.max(0, row.attempts - 1) : row.attempts,
          last_error: result.error,
          next_attempt_at: result.retryAt ?? new Date().toISOString(),
          claimed_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", row.id)
        .eq("status", "sending")
        .eq("attempts", row.attempts);
      warn("release", error);
    },

    async loadOrder(orderId) {
      const { data: order, error } = await db
        .from("music_orders")
        .select("id, profile_id, payment_status, customer_email, profiles(name, username, about_email), music_order_items(item_type, track_id, release_id)")
        .eq("id", orderId)
        .maybeSingle();
      if (error || !order) return null;

      const items = (order.music_order_items || []) as { item_type: string; track_id: string | null; release_id: string | null }[];
      const songIds = items.filter((i) => i.item_type === "song" && i.track_id).map((i) => i.track_id as string);
      const releaseIds = items.filter((i) => i.item_type === "release" && i.release_id).map((i) => i.release_id as string);
      const hasMusicItems = songIds.length + releaseIds.length > 0;

      const cols = "id, title, artist_name, protected_audio_path, download_enabled, release_id, sort_order, profile_id";
      const [songs, releaseTracks] = await Promise.all([
        songIds.length ? db.from("tracks").select(cols).in("id", songIds) : Promise.resolve({ data: [] }),
        releaseIds.length ? db.from("tracks").select(cols).in("release_id", releaseIds).order("sort_order", { ascending: true }) : Promise.resolve({ data: [] }),
      ]);
      const byId = new Map<string, any>();
      for (const t of [...(songs.data || []), ...(releaseTracks.data || [])]) byId.set(t.id, t);

      // Same entitlement rule as /api/music/tracks/[id]/audio: a song line grants that track, a release line grants
      // that release's tracks, and the track must belong to the order's own artist.
      const ordered: any[] = [];
      for (const item of items) {
        if (item.item_type === "song" && item.track_id) ordered.push(byId.get(item.track_id));
        if (item.item_type === "release" && item.release_id) {
          ordered.push(...(releaseTracks.data || []).filter((t: any) => t.release_id === item.release_id));
        }
      }
      const seen = new Set<string>();
      const tracks: DeliveryTrack[] = [];
      let unavailableTracks = 0;
      for (const t of ordered) {
        if (!t || seen.has(t.id)) continue;
        if (t.profile_id !== order.profile_id) continue;
        // Downloads on but no protected file: the fan paid for something that is not there (reported, not silently skipped).
        if (!t.protected_audio_path) {
          if (t.download_enabled !== false) {
            seen.add(t.id);
            unavailableTracks += 1;
          }
          continue;
        }
        seen.add(t.id);
        tracks.push({
          id: t.id,
          title: t.title,
          artistName: t.artist_name || "",
          path: t.protected_audio_path,
          downloadEnabled: t.download_enabled !== false,
        });
      }

      const profile = Array.isArray(order.profiles) ? order.profiles[0] : order.profiles;
      return {
        id: order.id,
        paymentStatus: order.payment_status ?? null,
        customerEmail: order.customer_email ?? null,
        artistName: profile?.name || profile?.username || "",
        replyTo: profile?.about_email || null,
        tracks,
        hasMusicItems,
        unavailableTracks,
      } satisfies DeliveryOrder;
    },

    async findByTokenHash(hash) {
      const { data, error } = await db.from("music_delivery_emails").select(COLUMNS).eq("token_hash", hash).maybeSingle();
      warn("findByTokenHash", error);
      return (data as DeliveryRow | null) ?? null;
    },

    async listDue(limit) {
      const nowIso = new Date().toISOString();
      const leaseCutoff = new Date(Date.now() - 300_000).toISOString();
      const [due, stuck, unverified] = await Promise.all([
        db.from("music_delivery_emails").select("order_id").in("status", ["pending", "failed"]).lte("next_attempt_at", nowIso).order("next_attempt_at").limit(limit),
        db.from("music_delivery_emails").select("order_id").eq("status", "sending").lt("claimed_at", leaseCutoff).limit(limit),
        // Paid orders whose verified activation never got recorded (a crash between "paid" and activation).
        db.from("music_delivery_emails").select("order_id, music_orders!inner(payment_status)").eq("status", "awaiting_payment").eq("music_orders.payment_status", "paid").limit(limit),
      ]);
      const ids = new Set<string>();
      for (const r of [...(due.data || []), ...(stuck.data || []), ...(unverified.data || [])]) ids.add(r.order_id);
      return [...ids].slice(0, limit);
    },

    // Paid song/release orders (last 30 days, newest first) that have no delivery row. PostgREST has no anti-join, so
    // this reads a bounded window with the one-to-one embed and filters here.
    async listPaidWithoutRow(limit) {
      const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
      const { data, error } = await db
        .from("music_orders")
        .select("id, status, music_delivery_emails(id), music_order_items(item_type)")
        .eq("payment_status", "paid")
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(300);
      warn("listPaidWithoutRow", error);
      const ids: string[] = [];
      for (const o of data || []) {
        if (o.status === "cancelled" || o.status === "refunded") continue;
        const hasRow = Array.isArray(o.music_delivery_emails) ? o.music_delivery_emails.length > 0 : !!o.music_delivery_emails;
        if (hasRow) continue;
        if (!(o.music_order_items || []).some((i: any) => i.item_type === "song" || i.item_type === "release")) continue;
        ids.push(o.id);
        if (ids.length >= limit) break;
      }
      return ids;
    },

    // Administrator restart: no cooldown, optional corrected address. Fenced on the status and attempt count it read, so
    // a concurrent worker that claimed the row in between makes this a no-op instead of overwriting its result.
    async adminRestart(orderId, newEmail) {
      const { data: row } = await db.from("music_delivery_emails").select(COLUMNS).eq("order_id", orderId).maybeSingle();
      if (!row || row.status === "sending") return null;
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (newEmail) patch.recipient_email = newEmail;
      if (row.status === "awaiting_payment" || row.status === "pending") {
        if (newEmail) {
          const { error } = await db.from("music_delivery_emails").update(patch).eq("order_id", orderId).eq("status", row.status);
          warn("adminRestart(address)", error);
        }
        return row as DeliveryRow;
      }
      const { data, error } = await db
        .from("music_delivery_emails")
        .update({
          ...patch,
          status: "pending",
          attempts_floor: row.attempts,
          next_attempt_at: new Date(Date.now() - 1000).toISOString(),
          claimed_at: null,
          token_version: row.token_version + 1,
          token_hash: null,
          token_expires_at: null,
          last_error: null,
        })
        .eq("order_id", orderId)
        .eq("status", row.status)
        .eq("attempts", row.attempts)
        .select(COLUMNS);
      warn("adminRestart", error);
      return Array.isArray(data) && data.length > 0 ? (data[0] as DeliveryRow) : null;
    },
  };
}

function splitPath(path: string): { dir: string; name: string } {
  const i = path.lastIndexOf("/");
  return i === -1 ? { dir: "", name: path } : { dir: path.slice(0, i), name: path.slice(i + 1) };
}

export function buildDeliveryDeps(admin: Admin = createAdminClient()): DeliveryDeps {
  return {
    store: buildDeliveryStore(admin),
    now: () => new Date(),
    random: () => Math.random(),
    tokenSecret: () => deliveryTokenSecret(),
    siteUrl: () => (process.env.NEXT_PUBLIC_SITE_URL || "https://ringoconnectltd.com").replace(/\/$/, ""),

    // Size from the storage listing, so a file that will not fit is never downloaded into memory at all.
    async fileSize(path) {
      const { dir, name } = splitPath(path);
      const { data, error } = await admin.storage.from(BUCKET).list(dir, { limit: 100, search: name });
      if (error) return null;
      const size = Number((data || []).find((f: any) => f.name === name)?.metadata?.size);
      return Number.isFinite(size) && size > 0 ? size : null;
    },

    // Asked only when the listing could not give a size: is the object really there? Unknown (an error) is reported as an
    // error, never as "missing", so the engine treats a storage hiccup as present.
    async fileExists(path) {
      const { dir, name } = splitPath(path);
      const { data, error } = await admin.storage.from(BUCKET).list(dir, { limit: 100, search: name });
      if (error) throw new Error(error.message);
      return (data || []).some((f: any) => f.name === name);
    },

    // The ORIGINAL file from the private bucket, fetched server-side with the service role. No URL — public or
    // signed — is created for it, and the bytes only ever go into the email request.
    async readFile(path) {
      const { data, error } = await admin.storage.from(BUCKET).download(path);
      if (error || !data) return null;
      return Buffer.from(await data.arrayBuffer());
    },

    async send(input) {
      // ADDITIVE: the Artist Appreciation Certificate(s) for this (already verified, already paid) order are added to this same email: extra attachments, one thank-you
      // paragraph and a key suffix. Nothing the delivery built is changed, and ANY problem (including the module failing to load) leaves `input` exactly as it was.
      let message = input;
      try {
        message = await (await import("@/lib/music/certificate/attach")).withMusicCertificates(admin, input);
      } catch (err) {
        console.error("music certificate unavailable; sending the delivery email without it:", (err as Error)?.message || err);
      }
      return sendEmail({
        to: message.to,
        subject: message.subject,
        html: message.html,
        replyTo: message.replyTo,
        attachments: message.attachments,
        idempotencyKey: message.idempotencyKey,
        log: { emailType: "music_delivery", resourceType: "music_order", resourceId: message.orderId },
      });
    },

    async verifyFapshiPaid(orderId) {
      const { data: order } = await admin
        .from("music_orders")
        .select("id, total, payment_method, pending_fapshi_trans_id")
        .eq("id", orderId)
        .maybeSingle();
      if (!order || order.payment_method !== "mobile_money" || !order.pending_fapshi_trans_id) return false;
      try {
        const tx = await fapshiGetStatus(order.pending_fapshi_trans_id);
        return tx.status === "SUCCESSFUL" && fapshiTxMatchesMusicOrder(tx, order as any);
      } catch {
        return false;
      }
    },
  };
}
