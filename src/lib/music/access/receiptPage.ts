import { getMusicReceiptData, type MusicReceiptData } from "@/lib/musicReceipt";
import { authorizeReceiptPage } from "./http";

// The receipt page's whole access decision, extracted so it can be tested by itself (the page file is only a thin renderer around it).
//
// Order matters and is part of the contract:
//   1. AUTHORIZE first, using only the order id and the credentials the visitor presented.
//   2. Only if that succeeded, load the receipt (this is the only place private order data — the buyer's name, email, items,
//      ticket codes — is read for this page, and the read also performs the Fapshi re-check for an unpaid order).
//   3. Anything else — a protected order without a credential, an unknown order, a link pasted onto the wrong artist's URL —
//      produces the SAME "locked" result, so the response cannot be used to tell which orders exist.
//
// A single-use ?u= unlock link is passed through untouched. It is NEVER redeemed here: redemption is the explicit
// POST /api/music/orders/[id]/redeem, so a plain GET (an email scanner, a link preview) cannot consume it.

export type ReceiptPageResult =
  | { kind: "locked"; unlockToken: string | null }
  | { kind: "receipt"; data: MusicReceiptData; grant: string | null };

export async function resolveReceiptPage(
  username: string,
  orderId: string,
  query: { k?: string; u?: string }
): Promise<ReceiptPageResult> {
  const locked: ReceiptPageResult = { kind: "locked", unlockToken: query.u || null };

  const access = await authorizeReceiptPage(orderId, { k: query.k });
  if (access.kind !== "granted") return locked;

  const data = await getMusicReceiptData(orderId);
  // The username check is defense in depth, and an unknown order lands here too (legacy-open orders pass step 1 whether or
  // not they exist), so "no such order" and "protected order" are indistinguishable.
  if (!data || data.artistUsername !== username) return locked;

  return { kind: "receipt", data, grant: access.grant };
}
