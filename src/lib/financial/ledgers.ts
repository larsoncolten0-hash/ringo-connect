// Admin Financial Overview (Phase 1): bounded, READ-ONLY reads of the existing financial tables. The only database verbs used in this folder are select / order / range /
// eq / neq / in / not / gte / lt. Nothing here inserts, updates, deletes or calls a database function. `admin` is the service-role client (createAdminClient), passed in so the
// readers stay testable; the page that calls them has already run assertAdmin().
//
// A source that cannot be read (table not applied, permission, timeout) comes back as { ok: false } and the figures that depend on it are shown as unavailable. Only the error
// CODE is kept: never a message, a query or a row.
export const PAGE_SIZE = 1000;
export const ROW_CAP = 5000;
export const IN_CHUNK = 150;

export type SourceStatus = { id: string; ok: boolean; rows: number; truncated: boolean; error?: string };
export type Fetched<T = any> = { rows: T[]; status: SourceStatus };

type Apply = (query: any) => any;

/** Reads up to ROW_CAP rows of `columns` from `table`, in id order. `truncated` means the cap was reached, so a total built from these rows is incomplete. */
export async function fetchRows<T = any>(admin: any, id: string, table: string, columns: string, apply?: Apply): Promise<Fetched<T>> {
  const rows: T[] = [];
  try {
    while (rows.length < ROW_CAP) {
      let query = admin.from(table).select(columns).order("id", { ascending: true });
      if (apply) query = apply(query);
      const { data, error } = await query.range(rows.length, rows.length + PAGE_SIZE - 1);
      if (error) return { rows: [], status: { id, ok: false, rows: 0, truncated: false, error: String(error.code || "query_failed").slice(0, 40) } };
      const page = (data || []) as T[];
      rows.push(...page);
      if (page.length < PAGE_SIZE) return { rows, status: { id, ok: true, rows: rows.length, truncated: false } };
    }
    return { rows, status: { id, ok: true, rows: rows.length, truncated: true } };
  } catch (err) {
    return { rows: [], status: { id, ok: false, rows: 0, truncated: false, error: String((err as Error)?.name || "threw").slice(0, 40) } };
  }
}

/** `column IN (ids)` in chunks, so a long id list never becomes an over-long request. */
export async function fetchRowsIn<T = any>(admin: any, id: string, table: string, columns: string, column: string, ids: string[]): Promise<Fetched<T>> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const rows: T[] = [];
  let truncated = false;
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    const part = await fetchRows<T>(admin, id, table, columns, (q) => q.in(column, unique.slice(i, i + IN_CHUNK)));
    if (!part.status.ok) return part;
    rows.push(...part.rows);
    truncated = truncated || part.status.truncated;
  }
  return { rows, status: { id, ok: true, rows: rows.length, truncated } };
}

/** The database column list for every table read, in one place so a reviewer can see exactly what is touched. */
export const COLUMNS = {
  musicEarnings: "id, artist_user_id, order_id, gross_amount, platform_fee, artist_amount, currency, status, available_at, created_at",
  commerceEarnings: "id, profile_id, creator_user_id, gross_amount, platform_fee, net_amount, currency, status, available_at, created_at",
  churchEarnings: "id, profile_id, creator_user_id, gross_amount, platform_fee, net_amount, currency, status, available_at, created_at",
  musicOrders: "id, profile_id, total, payment_method, payment_status, pending_fapshi_trans_id, created_at",
  musicPayouts: "id, artist_user_id, amount, currency, status, fapshi_trans_id, requested_at, processed_at",
  shopPayouts: "id, creator_user_id, amount, currency, status, fapshi_trans_id, requested_at, processed_at",
  churchPayouts: "id, creator_user_id, amount, currency, status, fapshi_trans_id, requested_at, processed_at",
  affiliatePayouts: "id, affiliate_user_id, amount, currency, status, fapshi_trans_id, requested_at, processed_at",
  ambassadorPayouts: "id, recipient_user_id, amount, currency, status, fapshi_trans_id, requested_at, processed_at",
  audit: "id, action, details, created_at",
  ambassadorActions: "id, action, target_table, target_id, created_at",
  demoProfiles: "id, user_id",
  paymentTransactions: "id, user_id, provider, provider_transaction_id, plan_name, amount, currency, status, created_at, updated_at",
  signupRequests: "id, customer_paid, pending_fapshi_trans_id, requested_plan_id, requested_interval, requested_addon_ids, created_at",
  plans: "id, name, price_xaf, price_xaf_yearly",
  addons: "id, price_xaf",
  customerPayments: "id, profile_id, status, provider_status, amount, currency, expires_at, created_at",
  churchGifts: "id, profile_id, status, provider_status, amount_xaf, currency, expires_at, created_at",
  protectionPayments: "id, profile_id, status, provider_status, amount, currency, expires_at, created_at",
  productOrders: "id, profile_id, status, created_at",
  protectionLedger: "id, protection_transaction_id, event_type, amount, currency, created_at",
  protectionTransactions: "id, profile_id",
  profiles: "id, user_id, username, name, category, currency",
} as const;

export const PAYOUT_AUDIT_ACTIONS = ["resolve_music_payout", "resolve_shop_payout", "resolve_affiliate_payout", "resolve_church_payout"] as const;
