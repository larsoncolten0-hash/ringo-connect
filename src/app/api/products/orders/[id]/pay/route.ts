import { getClientIp } from "@/lib/customer/codes";
import { initiateProductPayment } from "@/lib/productCheckout/initiatePayment";
import { buildCheckoutDeps, internalError, respond } from "@/lib/productCheckout/http";

// A payment request may wait on Fapshi (its own timeout is 20 s) after several database reads. An explicit limit stops the host's default from cutting it short,
// which the customer would see as an unexplained failure while a prompt may already be on their phone. Same value as the signup pay route. Nothing about the request itself changes.
export const maxDuration = 30;

// Start the Fapshi payment for an order. Body: { phone, medium } only — the amount and currency are
// always read from the order itself. Public like the other guest checkout routes: the order id is
// unguessable, and every check (status, expiry, eligibility, one live attempt, attempt cap) runs
// server-side.
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const body = await request.json().catch(() => null);
    return respond(await initiateProductPayment(buildCheckoutDeps(), params.id, body, { clientKey: getClientIp(request.headers) }));
  } catch (err) {
    return internalError(err);
  }
}
