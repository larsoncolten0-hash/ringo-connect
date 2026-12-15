import { createAdminClient } from "@/lib/supabase/server";
import { kindOfError, type FailureKind } from "./classify";
import { buildDeliveryStore } from "./deps";

// Read-only picture of the music delivery pipeline for the admin monitor. SERVER ONLY: the rows it returns carry the
// buyer's email address, so it is only ever called from an admin-gated page or route (the admin layout and
// assertAdmin), never from anything an artist or a fan can reach.
//
// How the states the owner asked about map onto what is stored (no new column was needed):
//   awaiting delivery    status awaiting_payment / pending
//   processing           status sending
//   sent to provider     status sent            — the provider ACCEPTED it; not proof the fan received it
//   delivered            email_delivery_logs.status = 'delivered' — the provider's own event, only if its webhook is configured
//   failed / retrying    status failed (retried at next_attempt_at)
//   needs manual attention  status abandoned (a bad address, a provider rejection, or attempts used up); last_error says which

export type MonitorRow = {
  orderId: string;
  status: string;
  attempts: number;
  kind: FailureKind | null;
  lastError: string | null;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  sentAt: string | null;
  recipientEmail: string; // admin-only
  locale: string;
  providerStatus: string | null;
};

export type DeliveryMonitor = {
  generatedAt: string;
  totals: {
    tracked: number; // orders with a delivery row
    awaiting: number;
    processing: number;
    sent: number;
    failed: number;
    needsAttention: number;
    skipped: number;
    stuckProcessing: number;
    paidWithoutRow: number; // capped, see paidWithoutRowCapped
    paidWithoutRowCapped: boolean;
  };
  provider: { delivered: number; bounced: number; complained: number; failed: number; accepted: number };
  attention: MonitorRow[];
};

const COLS = "order_id, status, attempts, last_error, updated_at, next_attempt_at, sent_at, recipient_email, locale, provider_message_id";

export async function getDeliveryMonitor(admin: ReturnType<typeof createAdminClient> = createAdminClient()): Promise<DeliveryMonitor> {
  const db = admin as any;
  const count = async (build: (q: any) => any): Promise<number> => {
    const { count: n } = await build(db.from("music_delivery_emails").select("order_id", { count: "exact", head: true }));
    return n ?? 0;
  };
  const logCount = async (status: string): Promise<number> => {
    const { count: n } = await db.from("email_delivery_logs").select("id", { count: "exact", head: true }).eq("email_type", "music_delivery").eq("status", status);
    return n ?? 0;
  };
  const staleCutoff = new Date(Date.now() - 300_000).toISOString();

  const [tracked, awaiting, pending, processing, sent, failed, abandoned, skipped, stuck, dDelivered, dBounced, dComplained, dFailed, dSent, withoutRow, attentionRes, stuckRes] = await Promise.all([
    count((q) => q),
    count((q) => q.eq("status", "awaiting_payment")),
    count((q) => q.eq("status", "pending")),
    count((q) => q.eq("status", "sending")),
    count((q) => q.eq("status", "sent")),
    count((q) => q.eq("status", "failed")),
    count((q) => q.eq("status", "abandoned")),
    count((q) => q.eq("status", "skipped")),
    count((q) => q.eq("status", "sending").lt("claimed_at", staleCutoff)),
    logCount("delivered"),
    logCount("bounced"),
    logCount("complained"),
    logCount("failed"),
    logCount("sent"),
    buildDeliveryStore(admin).listPaidWithoutRow!(100),
    db.from("music_delivery_emails").select(COLS).in("status", ["abandoned", "failed"]).order("updated_at", { ascending: false }).limit(50),
    db.from("music_delivery_emails").select(COLS).eq("status", "sending").lt("claimed_at", staleCutoff).order("updated_at", { ascending: false }).limit(20),
  ]);

  const rows: any[] = [...(attentionRes.data || []), ...(stuckRes.data || [])];

  // The provider's own verdict on the messages we are about to show, from the log its webhook updates.
  const messageIds = rows.map((r) => r.provider_message_id).filter(Boolean);
  const providerByMessage = new Map<string, string>();
  if (messageIds.length) {
    const { data: logs } = await db.from("email_delivery_logs").select("provider_message_id, status").in("provider_message_id", messageIds);
    for (const l of logs || []) providerByMessage.set(l.provider_message_id, l.status);
  }

  return {
    generatedAt: new Date().toISOString(),
    totals: {
      tracked,
      awaiting: awaiting + pending,
      processing,
      sent,
      failed,
      needsAttention: abandoned,
      skipped,
      stuckProcessing: stuck,
      paidWithoutRow: withoutRow.length,
      paidWithoutRowCapped: withoutRow.length >= 100,
    },
    provider: { delivered: dDelivered, bounced: dBounced, complained: dComplained, failed: dFailed, accepted: dSent },
    attention: rows.map((r) => ({
      orderId: r.order_id,
      status: r.status === "sending" ? "stuck_sending" : r.status,
      attempts: r.attempts,
      kind: kindOfError(r.last_error),
      lastError: r.last_error,
      lastAttemptAt: r.updated_at,
      nextAttemptAt: r.next_attempt_at,
      sentAt: r.sent_at,
      recipientEmail: r.recipient_email,
      locale: r.locale,
      providerStatus: r.provider_message_id ? providerByMessage.get(r.provider_message_id) ?? null : null,
    })),
  };
}
