// The real dependencies for startPlanPayment (src/lib/billing/fapshiPlanPayment.ts). Server only.
// It touches the columns these routes already write on payment_transactions (user_id, provider, provider_transaction_id, plan_name, billing_interval, amount, currency, status)
// plus created_at / updated_at, which the table already has. Every write is conditional and its result is read. The Fapshi function is the existing one, passed through unchanged.

import { randomBytes } from "crypto";
import { recordAttemptFromLog } from "@/lib/paymentAttempts";
import { fapshiDirectPay } from "@/lib/fapshi";
import type { PlanPayDeps } from "./fapshiPlanPayment";

export function buildPlanPayDeps(admin: any): PlanPayDeps {
  return {
    async findOpen({ userId, planName, interval, sinceIso }) {
      const { data, error } = await admin
        .from("payment_transactions")
        .select("id, provider_transaction_id, created_at")
        .eq("user_id", userId)
        .eq("provider", "fapshi")
        .eq("plan_name", planName)
        .eq("billing_interval", interval)
        .eq("status", "pending")
        .gte("created_at", sinceIso)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(5);
      if (error) return null;
      return (data ?? []) as any[];
    },

    async reserve({ userId, planName, interval, amount, attemptId }) {
      const { data, error } = await admin
        .from("payment_transactions")
        .insert({ user_id: userId, provider: "fapshi", provider_transaction_id: attemptId, plan_name: planName, billing_interval: interval, amount, currency: "XAF", status: "pending" })
        .select("id")
        .single();
      if (error || !data?.id) return null;
      return { id: String(data.id) };
    },

    async release({ rowId, attemptId }) {
      await admin
        .from("payment_transactions")
        .update({ status: "failed", updated_at: new Date().toISOString() })
        .eq("id", rowId)
        .eq("provider_transaction_id", attemptId)
        .eq("status", "pending");
    },

    async record({ rowId, attemptId, transId }) {
      const { data, error } = await admin
        .from("payment_transactions")
        .update({ provider_transaction_id: transId, updated_at: new Date().toISOString() })
        .eq("id", rowId)
        .eq("provider_transaction_id", attemptId)
        .eq("status", "pending")
        .select("id");
      if (error) return "error";
      return (data?.length ?? 0) > 0 ? "saved" : "conflict";
    },

    async readRow(rowId) {
      const { data, error } = await admin.from("payment_transactions").select("provider_transaction_id").eq("id", rowId).maybeSingle();
      if (error) throw new Error("payment_transactions read failed");
      return data ?? null;
    },

    fapshiDirectPay: (p) => fapshiDirectPay({ ...p, medium: p.medium as "mobile money" | "orange money" }),
    now: () => Date.now(),
    newAttemptId: () => randomBytes(9).toString("hex"),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (event, data) => {
      console.warn(`[plan-pay] ${event}`, data ?? {});
      recordAttemptFromLog(event, data);
    },
  };
}
