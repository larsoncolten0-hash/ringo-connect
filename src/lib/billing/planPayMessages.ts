// What the browser shows when a plan / bundle / Association payment could not be started (src/lib/billing/fapshiPlanPayment.ts answers a `code`). The words come from the
// customer's own language (t.subscription.*); the server's English text is only a last-resort fallback for a code this file does not know.

export interface PlanPayCopy {
  payNotStarted: string;
  payInProgress: string;
  payUncertain: string;
  payNotRecorded: string;
  payUnavailable: string;
}

export function planPayErrorMessage(data: { code?: unknown; error?: unknown } | null | undefined, copy: PlanPayCopy, fallback: string): string {
  switch (data?.code) {
    case "rejected":
      return copy.payNotStarted;
    case "payment_in_progress":
      return copy.payInProgress;
    case "uncertain":
      return copy.payUncertain;
    case "not_recorded":
      return copy.payNotRecorded;
    case "temporarily_unavailable":
      return copy.payUnavailable;
    default:
      return typeof data?.error === "string" && data.error ? data.error : fallback;
  }
}
