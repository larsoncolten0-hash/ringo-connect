// The real dependencies for startMusicPayment (src/lib/music/pay/start.ts). Server only.
// Every write is conditional and its result is read: a failure or a lost race is reported, never ignored. The Fapshi functions are the existing ones, passed through unchanged.

import { randomBytes } from "crypto";
import { recordAttemptFromLog } from "@/lib/paymentAttempts";
import { fapshiDirectPay, fapshiGetStatus } from "@/lib/fapshi";
import { getPlatformSettings } from "@/lib/platformSettings";
import { checkAndConfirmFapshiOrder } from "@/lib/musicOrderPayment";
import type { MusicOrderForPay, MusicPayDeps } from "./start";
import { buildMusicRecoveryDeps, recoverMusicReference } from "./recover";

const ORDER_COLUMNS = "id, total, payment_method, payment_status, pending_fapshi_trans_id, created_at, updated_at, profiles(username, name, currency, is_demo)";
const CONFIRM_COLUMNS = "id, total, pending_fapshi_trans_id, payment_status, payment_method, profiles(id, user_id, currency), music_order_items(item_type)";

export function buildMusicPayDeps(admin: any): MusicPayDeps {
  return {
    async fapshiEnabled() {
      return (await getPlatformSettings()).fapshiEnabled;
    },

    async getOrder(orderId) {
      const { data, error } = await admin.from("music_orders").select(ORDER_COLUMNS).eq("id", orderId).maybeSingle();
      if (error) throw new Error(`music_orders read failed (${error.code || "error"})`);
      if (!data) return null;
      const { profiles, ...rest } = data as any;
      return { ...rest, profile: profiles ?? null } as MusicOrderForPay;
    },

    async claim(orderId, { expectUpdatedAt, expectRef, newUpdatedAt }) {
      const patch: Record<string, unknown> = { updated_at: newUpdatedAt };
      if (expectRef !== null) patch.pending_fapshi_trans_id = null; // the claim retires the dead reference in the SAME conditional write (the retired id is in the server log)
      let q = admin.from("music_orders").update(patch).eq("id", orderId).eq("updated_at", expectUpdatedAt);
      q = expectRef === null ? q.is("pending_fapshi_trans_id", null) : q.eq("pending_fapshi_trans_id", expectRef);
      const { data, error } = await q.select("id");
      if (error) return "error";
      return (data?.length ?? 0) > 0;
    },

    async release(orderId, { claimedAt, restoreTo, restoreRef }) {
      // Only while the claim is still ours and nothing was stored into the slot. Gives back the marker and the reference the claim retired.
      const patch: Record<string, unknown> = { updated_at: restoreTo };
      if (restoreRef !== null) patch.pending_fapshi_trans_id = restoreRef;
      await admin.from("music_orders").update(patch).eq("id", orderId).eq("updated_at", claimedAt).is("pending_fapshi_trans_id", null);
    },

    async saveReference(orderId, { claimedAt, transId }) {
      // Only into the claimed, EMPTY slot: a reference that is already there (ours, or anyone else's) is never overwritten.
      const q = admin.from("music_orders").update({ pending_fapshi_trans_id: transId }).eq("id", orderId).eq("updated_at", claimedAt).is("pending_fapshi_trans_id", null);
      const { data, error } = await q.select("id");
      if (error) return "error";
      return (data?.length ?? 0) > 0 ? "saved" : "conflict";
    },

    directPay: (p) => fapshiDirectPay({ ...p, medium: p.medium as "mobile money" | "orange money" }),
    // The pre-check of an earlier attempt is bounded (5 s, one quick retry: at most about 10 s) so that it can never use up the time the route needs for the payment request itself.
    getStatus: (transId) => fapshiGetStatus(transId, { timeoutMs: 5000, retryDelaysMs: [300] }),

    async confirmPaid(orderId) {
      const { data, error } = await admin.from("music_orders").select(CONFIRM_COLUMNS).eq("id", orderId).maybeSingle();
      if (error || !data) throw new Error("music_orders read failed");
      return checkAndConfirmFapshiOrder(admin, data as any);
    },

    recoverReference: (order) => recoverMusicReference(buildMusicRecoveryDeps(admin), order),

    now: () => Date.now(),
    newSuffix: () => `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (event, data) => {
      console.warn(`[music-pay] ${event}`, data ?? {});
      recordAttemptFromLog(event, data);
    },
  };
}
