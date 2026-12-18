// How a payment lane reads an error thrown by a payment provider call. Pure: no imports, no I/O, no provider code. It only looks at two plain fields that the provider
// client already puts on its errors (`httpStatus`: the provider ANSWERED with that status; `uncertain`: the request MAY have been executed although there is no clean
// answer), so it can be shared by every lane without touching, importing or changing any provider file.
//
// The one rule: only a CLEAR refusal (see isClearProviderRefusal: a 400 / 401 / 403 / 422 carrying Fapshi's own message) is a failure. Everything else (a timeout, a lost connection, a 5xx, an unreadable reply, a missing transaction id, an error
// of a kind we do not recognise, an exception after the call) is UNCERTAIN: the request may have reached the provider and a prompt may be on the payer's phone.
// An uncertain attempt is never recorded as failed and never followed by a second request while it could still complete.

type ProviderErrorLike = { httpStatus?: unknown; uncertain?: unknown; message?: unknown } | null | undefined;

/**
 * Only these statuses can establish that Fapshi rejected a payment request BEFORE creating anything: the request itself was invalid (400, 422) or not allowed
 * (401, 403). Every other 4xx is NOT proof: 404 (could be a wrong route or gateway), 408, 409 (a conflict may mean something already exists), 425, 429 (a gateway
 * can add it in front of a request that was processed), 499 and any other code are ambiguous and stay UNCERTAIN.
 */
export const REFUSAL_STATUSES: readonly number[] = [400, 401, 403, 422];

/** The client's own fallback text when the reply carried no JSON `message` ("Fapshi direct-pay failed (400)"): a gateway, proxy or HTML error page, not Fapshi's own answer. */
const GENERIC_CLIENT_MESSAGE = /^Fapshi\b[^\n]*\bfailed \(\d{3}\)$/;

/**
 * A CLEAR refusal: Fapshi itself answered, with a status that means "rejected before any payment was created", and said why. All of these must hold:
 *   - the error is not flagged uncertain;
 *   - httpStatus is one of REFUSAL_STATUSES;
 *   - the error carries a message of Fapshi's own (the client fell back to its generic "... failed (NNN)" text when the reply was empty, not JSON or an HTML page).
 * Anything else, including a refusal-looking status with no message of Fapshi's own, is uncertain: when the evidence is missing, we do not guess.
 */
export function isClearProviderRefusal(err: unknown): boolean {
  const e = err as ProviderErrorLike;
  if (!e || typeof e !== "object" || e.uncertain === true) return false;
  if (typeof e.httpStatus !== "number" || !REFUSAL_STATUSES.includes(e.httpStatus)) return false;
  const message = (e as { message?: unknown }).message;
  return typeof message === "string" && message.trim() !== "" && !GENERIC_CLIENT_MESSAGE.test(message.trim());
}

/** Everything that is not a clear refusal. */
export const isUncertainProviderOutcome = (err: unknown): boolean => !isClearProviderRefusal(err);

/**
 * A status lookup that the provider answered with 400 or 404: the reference is malformed or no transaction with that id was ever issued for this service
 * (Fapshi's documented meaning: "it means the transaction does not exist"). No money can have moved under it, so it is not a live attempt and not a failed payment
 * either. Any other error (5xx, 429, 403, a timeout, a lost connection) says nothing about the transaction and must NOT be read this way.
 */
export function isUnknownReference(err: unknown): boolean {
  const e = err as ProviderErrorLike;
  return !!e && typeof e === "object" && e.uncertain !== true && (e.httpStatus === 404 || e.httpStatus === 400);
}
