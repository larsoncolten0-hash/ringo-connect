import { createAdminClient } from "@/lib/supabase/server";
import { withKind } from "./classify";

// What the email provider tells us AFTER it accepted a delivery email (Resend's webhook, src/app/api/email/webhook).
//
// "sent" in music_delivery_emails means only "the provider accepted the message". Whether it reached the inbox is
// reported later, by the provider, as delivered / bounced / complained / failed. The webhook already records those in
// email_delivery_logs; this connects them back to the delivery so a bounce stops being invisible:
//   * a permanent bounce or a spam complaint means the address is wrong or hostile — the delivery goes to manual
//     attention (an administrator can correct the address and retry) and is NOT retried to the same address;
//   * a temporary bounce or a provider-side failure re-opens the delivery for ONE more send per link version, with a new
//     provider idempotency key (the old key would just be answered with the original message), up to a small cap so a
//     mailbox that keeps bouncing cannot loop forever.
// A "delivered" event changes nothing here: the provider-confirmed state is read from email_delivery_logs by the monitor.

export type ProviderEvent = { type: string; bounceType?: string | null; reason?: string | null };
export type ProviderDecision = { action: "none" } | { action: "manual"; error: string } | { action: "reopen"; error: string; waitMinutes: number };

// token_version starts at 1; each automatic re-send adds one. Two automatic re-sends, then a person decides.
export const MAX_AUTOMATIC_TOKEN_VERSION = 3;
export const BOUNCE_RETRY_MINUTES = 15;

export function decideProviderEvent(row: { status: string; token_version: number }, ev: ProviderEvent): ProviderDecision {
  if (row.status !== "sent") return { action: "none" };
  const reason = String(ev.reason || "").slice(0, 300) || "no detail";
  switch (ev.type) {
    case "email.complained":
      return { action: "manual", error: withKind("permanent_recipient", `complained: ${reason}`) };
    case "email.bounced":
      if (ev.bounceType === "Permanent") return { action: "manual", error: withKind("permanent_recipient", `bounced: ${reason}`) };
    // falls through: a temporary bounce is handled like a provider failure
    case "email.failed":
      if (row.token_version >= MAX_AUTOMATIC_TOKEN_VERSION) return { action: "manual", error: withKind("temporary", `${ev.type === "email.failed" ? "failed" : "bounced"} repeatedly: ${reason}`) };
      return { action: "reopen", error: withKind("temporary", `${ev.type === "email.failed" ? "provider_failed" : "bounced_temporarily"}: ${reason}`), waitMinutes: BOUNCE_RETRY_MINUTES };
    default:
      return { action: "none" };
  }
}

/** Applies one provider event to the delivery that sent that message, if any. Never throws; unknown messages are ignored. */
export async function applyProviderEventToMusicDelivery(admin: ReturnType<typeof createAdminClient>, messageId: string | undefined, ev: ProviderEvent): Promise<"none" | "manual" | "reopened"> {
  if (!messageId) return "none";
  try {
    const db = admin as any;
    const { data: row } = await db.from("music_delivery_emails").select("id, status, attempts, token_version").eq("provider_message_id", messageId).maybeSingle();
    if (!row) return "none";
    const decision = decideProviderEvent(row, ev);
    if (decision.action === "none") return "none";

    const now = new Date();
    const patch =
      decision.action === "manual"
        ? { status: "abandoned", last_error: decision.error, claimed_at: null, updated_at: now.toISOString() }
        : {
            status: "pending",
            attempts_floor: row.attempts,
            next_attempt_at: new Date(now.getTime() + decision.waitMinutes * 60_000).toISOString(),
            claimed_at: null,
            token_version: row.token_version + 1,
            token_hash: null,
            token_expires_at: null,
            last_error: decision.error,
            updated_at: now.toISOString(),
          };
    // Fenced on the message id and status, so a newer send (a different message id) is never touched.
    const { data: updated } = await db.from("music_delivery_emails").update(patch).eq("id", row.id).eq("status", "sent").eq("provider_message_id", messageId).select("id");
    if (!updated?.length) return "none";
    return decision.action === "manual" ? "manual" : "reopened";
  } catch (err) {
    console.error("music delivery provider event failed:", (err as Error)?.message || err);
    return "none";
  }
}
