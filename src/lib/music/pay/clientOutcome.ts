// How the browser understands the answer of POST /api/music/orders/[id]/pay. Browser-safe: no imports, no I/O.
//
// One rule decides everything: the customer is told a payment FAILED only when it is CONFIRMED that nothing was sent. Anything we cannot be sure about
// (the request never got an answer, the answer was not JSON, the server errored, a code we do not know, an attempt that may still be open) is UNCERTAIN:
// the customer is told we are checking, is not invited to pay again, and the existing attempt is followed through the status route instead.

export type PayOutcome =
  | { kind: "started" } // the prompt is out and recorded: follow it
  | { kind: "paid" } // the order is already paid
  | { kind: "uncertain" } // a payment may exist: check it, never encourage a second one
  | { kind: "review" } // money was collected but could not be matched to this order: a person must look; never pay again, never "failed"
  | { kind: "not_started"; reason: "rejected" | "unavailable" | "try_again" } // confirmed: nothing was sent, so trying again is safe
  | { kind: "demo" };

/** `httpStatus` is null when the request itself failed (offline, aborted, blocked). `body` is null when the reply was not JSON. */
export function classifyPayResponse(httpStatus: number | null, body: unknown): PayOutcome {
  if (httpStatus === null) return { kind: "uncertain" };
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { kind: "uncertain" };
  const b = body as { code?: unknown; started?: unknown; resumed?: unknown; alreadyPaid?: unknown };
  const code = typeof b.code === "string" ? b.code : "";

  if (httpStatus >= 200 && httpStatus < 300) {
    if (b.alreadyPaid === true) return { kind: "paid" };
    if (b.started === true || b.resumed === true) return { kind: "started" };
    return { kind: "uncertain" }; // a 2xx we do not understand is not a confirmed start
  }
  switch (code) {
    case "demo_checkout_disabled":
      return { kind: "demo" };
    // Confirmed that nothing was sent (the server refused before, or Fapshi clearly refused):
    case "rejected":
    case "invalid_input":
    case "wrong_method":
    case "currency_unsupported":
    case "invalid_amount":
    case "not_found":
      return { kind: "not_started", reason: "rejected" };
    case "unavailable":
      return { kind: "not_started", reason: "unavailable" };
    case "temporarily_unavailable":
      return { kind: "not_started", reason: "try_again" };
    // May exist, or cannot be told yet:
    // Money moved but the verified path refuses to attach it to this order:
    case "payment_review":
      return { kind: "review" };
    case "payment_in_progress":
    case "provider_unavailable":
    case "uncertain":
    case "not_recorded":
    default:
      return { kind: "uncertain" };
  }
}

/** What the status route says about an attempt, as the customer should see it. null = no verdict yet. */
export function classifyPayStatus(httpStatus: number | null, body: unknown): "paid" | "failed" | "pending" | "unknown" {
  if (httpStatus === null || typeof body !== "object" || body === null) return "unknown";
  const status = (body as { status?: unknown }).status;
  if (status === "SUCCESSFUL") return "paid";
  if (status === "FAILED" || status === "EXPIRED") return "failed"; // Fapshi's own final verdict
  if (typeof status === "string") return "pending";
  return "unknown"; // e.g. 404 "no payment has been started", or a 502 while the provider cannot be reached
}
