import { createAdminClient } from "@/lib/supabase/server";
import { fapshiGetStatus, type FapshiStatus } from "@/lib/fapshi";
import { fapshiTxMatchesMusicOrder } from "@/lib/musicOrderPaymentBinding";
import { getMusicPayoutSettings, getEffectiveMusicCommissionRate } from "@/lib/musicPayoutSettings";
import { sendMusicOrderReceiptEmail } from "@/lib/email/sendMusicOrderReceipt";
import { sendPushAndBellToUser } from "@/lib/push/withBell";
import { formatPrice } from "@/lib/currency";
import { buildDeliveryDeps } from "@/lib/music/delivery/deps";
import { activateVerifiedDelivery, processDelivery } from "@/lib/music/delivery/engine";

// Shared by /api/music/orders/[id]/pay-status (the short active-polling
// window right after a fan starts a Mobile Money payment) AND
// /api/music/orders/[id] (the long-lived poll the confirmation screen
// keeps running for as long as the fan has that tab open — see
// MusicStorePage.tsx). Extracted so a fan who takes longer than the
// pay-status screen's own ~2min timeout to approve the USSD prompt still
// gets marked 'paid' automatically the moment Fapshi confirms it, without
// ever needing the artist to touch anything by hand. That artist-marks-it
// path stays the ONLY route for cash/card orders (see MusicOrdersView.tsx)
// — this function only ever runs for an order that actually went through
// real automatic Mobile Money collection (payment_method 'mobile_money'
// with a pending_fapshi_trans_id).
//
// This is the one and only place a music_sale_earnings row is ever
// created — see the migration's header comment for why that matters: a
// cash/card order the artist marks paid by hand must never generate a
// "Ringo owes you 90%" entry, because Ringo never touched that money.
export async function checkAndConfirmFapshiOrder(
  admin: ReturnType<typeof createAdminClient>,
  order: {
    id: string;
    total: number;
    pending_fapshi_trans_id: string | null;
    payment_status: string;
    payment_method: string;
    profiles: { id?: string; user_id: string; currency: string | null } | null;
    music_order_items?: { item_type: string }[];
  }
): Promise<FapshiStatus | null> {
  if (order.payment_method !== "mobile_money" || !order.pending_fapshi_trans_id) return null;
  if (order.payment_status === "paid") return "SUCCESSFUL";

  const tx = await fapshiGetStatus(order.pending_fapshi_trans_id);

  // The stored transaction id is writable by the artist (RLS), so "a successful transaction" proves nothing by itself: it must be THIS order's own
  // transaction, for THIS order's amount, or no sale and no earnings row are created (see musicOrderPaymentBinding.ts).
  if (tx.status === "SUCCESSFUL" && !fapshiTxMatchesMusicOrder(tx, order)) {
    console.error(`music order ${order.id}: Fapshi transaction does not belong to this order or its amount differs; not confirming`);
    return "FAILED";
  }

  if (tx.status === "SUCCESSFUL") {
    const profile = order.profiles;
    // A confirmed online payment also closes out the order itself — no
    // artist click needed, unlike the cash/card "Mark Completed" flow — as
    // long as there's nothing left to physically hand over. A 'merch' line
    // still needs the artist to pack/ship it, so those orders stay
    // 'pending' for the artist to complete by hand once that's done; a
    // purely digital order (song/release/ticket/support) has nothing left
    // to do once it's paid.
    const hasPhysicalItem = (order.music_order_items || []).some((i) => i.item_type === "merch");
    // Claim the "just became paid" moment atomically: several polls (the
    // pay-status screen, the confirmation tab's long poll, the scanner, the
    // ticket pass, the receipt page) can all be in flight at once, each
    // having read the order as unpaid before any of them wrote. Only the
    // call whose UPDATE actually changes the row gets a result back, so only
    // that one sends the "Payment received" push/bell below — otherwise the
    // artist got one notification per overlapping poll for a single sale.
    const { data: claimed, error: claimError } = await admin
      .from("music_orders")
      .update({ payment_status: "paid", ...(hasPhysicalItem ? {} : { status: "completed" }) })
      .eq("id", order.id)
      .or("payment_status.is.null,payment_status.neq.paid")
      .select("id");
    // Fapshi confirmed the payment but the order could NOT be recorded as paid. Nothing that depends on "paid" may happen yet (earnings row, receipt email, MP3
    // delivery, push): doing it now would leave an unpaid order with a sale, a receipt and a delivered song behind it. Stop here; the next check (the fan's
    // poll, the order poll, the sweep) repeats this whole step, which is idempotent, so the payment is applied exactly once when the write works.
    if (claimError) {
      console.error(`music order ${order.id}: payment confirmed by Fapshi but the order could not be marked paid (${claimError.code ?? "error"}); will be retried`);
      throw new Error("music order could not be marked paid");
    }
    const justPaid = (claimed?.length ?? 0) > 0;

    if (profile?.user_id) {
      // Idempotent against a race between two near-simultaneous checks:
      // order_id is unique on music_sale_earnings, so a second insert
      // attempt for the same order is simply ignored.
      const musicSettings = await getMusicPayoutSettings();
      // 2026 pricing restructure — the artist's own plan can override the
      // global rate (Basic 10% / Pro 8% / Business Basic 8% / Business Pro
      // 7%); falls back to the platform default when their plan has no
      // override set. See getEffectiveMusicCommissionRate's own comment.
      const commissionRate = await getEffectiveMusicCommissionRate(profile.user_id);
      const gross = Number(order.total);
      const platformFee = Math.round(gross * commissionRate * 100) / 100;
      const artistAmount = Math.round((gross - platformFee) * 100) / 100;
      const availableAt = new Date();
      availableAt.setDate(availableAt.getDate() + musicSettings.musicPayoutHoldDays);

      await admin
        .from("music_sale_earnings")
        .insert({
          artist_user_id: profile.user_id,
          order_id: order.id,
          gross_amount: gross,
          commission_rate: commissionRate,
          platform_fee: platformFee,
          artist_amount: artistAmount,
          currency: profile.currency || "XAF",
          available_at: availableAt.toISOString(),
        })
        .select()
        .maybeSingle();
      // Deliberately not checking the error here beyond letting it be a
      // no-op on the unique(order_id) conflict — a real insert failure
      // would leave the order 'paid' (correct — the fan already paid and
      // must get access) with the earnings row missing, which is safely
      // recoverable by an admin from the data directly rather than ever
      // blocking the fan's access on the artist's own bookkeeping.

      // Unlike mark-paid/route.ts (the artist manually confirming their
      // own cash/card sale — they already know), this path confirms an
      // automatic Mobile Money payment the artist wasn't watching, so a
      // push here is the actual "you got paid" moment for them.
      if (justPaid) {
        await sendPushAndBellToUser(admin, profile.user_id, {
          category: "payment_received",
          title: "Payment received",
          body: `You received ${formatPrice(gross, profile.currency || "XAF")} for a sale.`,
          url: `/dashboard/music/orders/${order.id}`,
        });
      }
    }

    try {
      await sendMusicOrderReceiptEmail(admin, order.id);
    } catch (err) {
      // Never let a receipt email failure undo or block the payment
      // confirmation the fan is actually waiting on — see the function's
      // own comment for why this is safe to just log and move on.
      console.error(`music order receipt email threw for order ${order.id}:`, err);
    }

    // Automatic MP3 delivery (src/lib/music/delivery). Reached ONLY here, after Fapshi confirmed this order's own
    // transaction for this amount (the checks above). Never able to fail the confirmation the fan is waiting on;
    // anything that goes wrong is retried from the polling/cron paths via retryDelivery.
    try {
      const deliveryDeps = buildDeliveryDeps(admin);
      if ((await activateVerifiedDelivery(deliveryDeps, order.id)) === "activated") await processDelivery(deliveryDeps, order.id);
    } catch (err) {
      console.error(`music delivery threw for order ${order.id}:`, err);
    }
  }

  return tx.status;
}
