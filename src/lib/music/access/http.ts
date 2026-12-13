import { getCustomerFromCookie } from "@/lib/customer/session";
import { resolveOwnedOrderIds } from "@/lib/customer/orderLinks";
import { buildAccessDeps } from "./deps";
import { authorizeOrderAccess, mintAccessGrant, type AccessDeps, type Decision } from "./engine";
import { ACCESS_GRANT_HEADER, ACCESS_KEY_HEADER } from "./keys";

// Request-level glue for the route handlers and the receipt page. Fail CLOSED: if the credential check itself errors
// (database trouble that is not just "feature not installed yet"), the answer is "no access", never "assume legacy".

// Headers every response that carries private order data must send.
export const PRIVATE_HEADERS = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } as const;

const ownsOrderFor = (orderId: string) => async () => {
  const session = await getCustomerFromCookie();
  if (!session) return false;
  return (await resolveOwnedOrderIds({ id: session.customer.id }, "music_order")).includes(orderId);
};

/** For API routes: reads the key / grant from headers (or ?k= / ?g=) and falls back to a signed-in customer who owns the order. */
export async function authorizeRequest(request: Request, orderId: string, deps: AccessDeps = buildAccessDeps()): Promise<Decision & { grant: string | null }> {
  try {
    const url = new URL(request.url);
    const decision = await authorizeOrderAccess(deps, orderId, {
      key: request.headers.get(ACCESS_KEY_HEADER) || url.searchParams.get("k"),
      grant: request.headers.get(ACCESS_GRANT_HEADER) || url.searchParams.get("g"),
      ownsOrder: ownsOrderFor(orderId),
    });
    return { ...decision, grant: decision.ok ? mintAccessGrant(deps, orderId) : null };
  } catch (err) {
    console.error(`music order access check failed for ${orderId}:`, (err as Error)?.message || err);
    return { ok: false, via: "none", grant: null };
  }
}

export type ReceiptAccess = { kind: "granted"; grant: string | null } | { kind: "locked" };

/**
 * For the receipt page: ?k= (a key) -> a signed-in owner -> the legacy policy. A single-use ?u= unlock link is deliberately
 * NOT redeemed here: a plain GET (an email scanner prefetching the link, a browser preview) must never consume it. The page
 * shows a button, and POST /api/music/orders/[id]/redeem exchanges it.
 */
export async function authorizeReceiptPage(orderId: string, query: { k?: string }, deps: AccessDeps = buildAccessDeps()): Promise<ReceiptAccess> {
  try {
    const decision = await authorizeOrderAccess(deps, orderId, { key: query.k ?? null, ownsOrder: ownsOrderFor(orderId) });
    return decision.ok ? { kind: "granted", grant: mintAccessGrant(deps, orderId) } : { kind: "locked" };
  } catch (err) {
    console.error(`music receipt access check failed for ${orderId}:`, (err as Error)?.message || err);
    return { kind: "locked" };
  }
}
