import { createAdminClient } from "@/lib/supabase/server";
import { sendEmail } from "@/lib/email/provider";
import { deliveryTokenSecret } from "../delivery/token";
import type { AccessDeps, AccessOrder, AccessStore, LegacyMode } from "./engine";

// Production wiring for the order-access engine (see engine.ts). Server-only: the service-role client is the ONLY
// identity allowed to touch music_order_access / music_order_access_keys (RLS on, no policies).
//
// A missing table or function (the migration has not been applied yet) means "this feature is dormant": reads answer
// "nothing enforced", so every existing link keeps working exactly as before. Any OTHER database error is thrown, and
// the routes then fail CLOSED (refuse) rather than guess.

type Admin = ReturnType<typeof createAdminClient>;

const MISSING = new Set(["42P01", "42883", "PGRST205", "PGRST202", "PGRST204"]);
const isMissing = (error: { code?: string } | null | undefined) => !!error && MISSING.has(String(error.code));

export function legacyOrderAccessMode(env: Record<string, string | undefined> = process.env): LegacyMode {
  return env.MUSIC_LEGACY_ORDER_ACCESS === "unlock" ? "unlock" : "open";
}

export function buildAccessStore(admin: Admin = createAdminClient()): AccessStore {
  const db = admin as any;
  return {
    async isEnforced(orderId) {
      const { data, error } = await db.from("music_order_access").select("order_id").eq("order_id", orderId).maybeSingle();
      if (isMissing(error)) return false;
      if (error) throw new Error(`isEnforced: ${error.message}`);
      return !!data;
    },
    async enforce(orderId) {
      const { error } = await db.from("music_order_access").upsert({ order_id: orderId }, { onConflict: "order_id", ignoreDuplicates: true });
      if (error) throw new Error(`enforce: ${error.message}`);
    },
    async insertKey(orderId, kind, keyHash, expiresAtIso) {
      const { error } = await db.from("music_order_access_keys").insert({ order_id: orderId, kind, key_hash: keyHash, expires_at: expiresAtIso });
      if (error) throw new Error(`insertKey: ${error.message}`);
    },
    async keyIsActive(orderId, keyHash, nowIso) {
      const { data, error } = await db
        .from("music_order_access_keys")
        .select("kind, expires_at, revoked_at")
        .eq("order_id", orderId)
        .eq("key_hash", keyHash)
        .maybeSingle();
      if (isMissing(error)) return false;
      if (error) throw new Error(`keyIsActive: ${error.message}`);
      return !!data && ["checkout", "email", "recovery"].includes(data.kind) && !data.revoked_at && new Date(data.expires_at).getTime() > new Date(nowIso).getTime();
    },
    async requestUnlock(orderId, keyHash, expiresAtIso, minIntervalSeconds, maxPerDay) {
      const { data, error } = await db.rpc("request_music_order_unlock", {
        p_order_id: orderId, p_key_hash: keyHash, p_expires_at: expiresAtIso, p_min_interval_seconds: minIntervalSeconds, p_max_per_day: maxPerDay,
      });
      if (error) throw new Error(`requestUnlock: ${error.message}`);
      return data === true;
    },
    async redeemUnlock(orderId, keyHash, newKeyHash, newExpiresIso) {
      const { data, error } = await db.rpc("redeem_music_order_unlock", {
        p_order_id: orderId, p_key_hash: keyHash, p_new_key_hash: newKeyHash, p_new_expires_at: newExpiresIso,
      });
      if (error) throw new Error(`redeemUnlock: ${error.message}`);
      return data === true;
    },
    async loadOrder(orderId): Promise<AccessOrder | null> {
      const { data, error } = await db
        .from("music_orders")
        .select("id, payment_status, customer_email, profiles(name, username)")
        .eq("id", orderId)
        .maybeSingle();
      if (error || !data) return null;
      const profile = Array.isArray(data.profiles) ? data.profiles[0] : data.profiles;
      return { paid: data.payment_status === "paid", email: data.customer_email ?? null, artistName: profile?.name || profile?.username || "", username: profile?.username ?? null };
    },
  };
}

export function buildAccessDeps(admin: Admin = createAdminClient()): AccessDeps {
  return {
    store: buildAccessStore(admin),
    now: () => new Date(),
    secret: () => deliveryTokenSecret(),
    legacyMode: () => legacyOrderAccessMode(),
    siteUrl: () => (process.env.NEXT_PUBLIC_SITE_URL || "https://ringoconnectltd.com").replace(/\/$/, ""),
    async sendEmail(input) {
      return sendEmail({
        to: input.to,
        subject: input.subject,
        html: input.html,
        idempotencyKey: input.idempotencyKey,
        log: { emailType: "music_order_unlock", resourceType: "music_order", resourceId: input.orderId },
      });
    },
  };
}
