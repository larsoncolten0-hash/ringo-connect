// The admin-configured minimum Church payout (platform_settings.church_min_payout_xaf), read for DISPLAY only: the church dashboard shows matured earnings as Available only once they reach
// it (src/lib/payouts/tuesday.ts releasableBalance). request_church_payout() enforces the very same column itself, inside the database, so this never decides what can be withdrawn.
// SERVER ONLY, settings only: it reads that one column and nothing else, with the service-role client the gift flow already uses (http.ts, receiptEmail.ts).
//
// Fails SAFE: if the setting cannot be read the answer is null, which the display treats as "no threshold" (the dashboard shows what it showed before this existed); the database
// still refuses an under-minimum request either way. The minimum is never hardcoded here.

import { createAdminClient } from "@/lib/supabase/server";

export async function readChurchPayoutMinimum(admin?: any): Promise<number | null> {
  try {
    const db = admin ?? createAdminClient();
    const { data, error } = await db.from("platform_settings").select("church_min_payout_xaf").limit(1).single();
    if (error || !data) return null;
    const n = Number(data.church_min_payout_xaf);
    return Number.isFinite(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}
