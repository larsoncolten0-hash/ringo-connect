// What a failed send means, and how long to wait before the next try. Pure — no I/O — so the engine, the
// provider-event handler and the tests all apply the same rules.
//
// A failure is one of:
//   temporary           network error, timeout, provider 5xx. Retried with backoff; counts against the attempt budget.
//   rate_limited        provider 429. Retried later and NOT counted: being throttled says nothing about the delivery.
//   provider_config     provider 401/403, or no provider configured. Retried later and NOT counted: this is our setup,
//                       not the fan's order, and the fix is on our side (key, verified sending domain).
//   permanent_recipient the address cannot receive mail (invalid, suppressed after a bounce/complaint). Never retried:
//                       it stops at once and waits for a person (an admin corrects the address and retries).
//   permanent_provider  any other provider 4xx. Never retried automatically.
//
// The kind is stored as a prefix of last_error ("temporary: …") so it is visible in the database and the admin
// monitor without a new column.

export type FailureKind = "temporary" | "rate_limited" | "provider_config" | "permanent_recipient" | "permanent_provider" | "missing_audio";

export const FAILURE_KINDS: FailureKind[] = ["temporary", "rate_limited", "provider_config", "permanent_recipient", "permanent_provider", "missing_audio"];

export type SendFailure = { error?: string; status?: number };

const RECIPIENT_REJECTION = /\b(invalid|malformed|not a valid|cannot be|undeliverable)\b[^.]*\b(to|email|e-mail|address|recipient)\b|\brecipient\b[^.]*\b(invalid|not allowed|rejected)\b/i;

export function classifyFailure({ error, status }: SendFailure): FailureKind {
  if (error === "provider_not_configured") return "provider_config";
  if (error === "all_recipients_suppressed") return "permanent_recipient";
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 403) return "provider_config";
  if (status === 400 || status === 422) return RECIPIENT_REJECTION.test(error || "") ? "permanent_recipient" : "permanent_provider";
  if (status !== undefined && status >= 400 && status < 500 && status !== 408) return "permanent_provider";
  // 5xx, 408, a network error or an unknown failure: the next attempt may well succeed.
  return "temporary";
}

/** Failures that wait for a person instead of retrying. */
export const isPermanent = (kind: FailureKind): boolean => kind === "permanent_recipient" || kind === "permanent_provider";

/** Failures that say nothing about this delivery, so the attempt is handed back. */
export const isRefundable = (kind: FailureKind): boolean => kind === "rate_limited" || kind === "provider_config";

export const withKind = (kind: FailureKind, detail: string): string => `${kind}: ${detail}`.slice(0, 500);

export function kindOfError(lastError: string | null | undefined): FailureKind | null {
  const head = String(lastError || "").split(":")[0].trim();
  return (FAILURE_KINDS as string[]).includes(head) ? (head as FailureKind) : null;
}

// Minutes to wait after failed attempt number n (1-based). Short at first so a blip is fixed quickly, then
// stretching to a day.
export const BACKOFF_MINUTES = [1, 5, 15, 60, 180, 360, 720, 1440];

/**
 * Backoff with jitter. `random` returns [0,1); omit it for the exact schedule (tests). With it, the wait is spread
 * over ±20% so a batch of deliveries that failed together (a provider outage) does not retry in lock step.
 */
export function backoffMinutes(attemptsUsed: number, random?: () => number): number {
  const base = BACKOFF_MINUTES[Math.min(Math.max(attemptsUsed, 1), BACKOFF_MINUTES.length) - 1];
  if (!random) return base;
  return Math.max(1, Math.round(base * (0.8 + random() * 0.4) * 100) / 100);
}

// Fixed waits for the failures that are not about the attempt count.
export const RATE_LIMIT_WAIT_MINUTES = 30;
export const PROVIDER_CONFIG_WAIT_MINUTES = 60;
export const MISSING_AUDIO_WAIT_MINUTES = 360;
