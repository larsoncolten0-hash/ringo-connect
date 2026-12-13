-- Automatic MP3 delivery by email for music purchases.
--
-- NOT APPLIED. Written for owner review; apply by hand in the Supabase SQL editor once approved.
--
-- WHY THIS TABLE EXISTS
--   The existing receipt email (music_orders.receipt_email_sent_at) claims "sent" BEFORE it calls the email
--   provider, so a failed send is never retried. Delivering a purchased song needs the opposite guarantee:
--   exactly one successful email per purchase, retried until it succeeds. That needs its own durable state
--   and an atomic claim, which cannot be bolted onto music_orders without changing an existing table.
--
-- WHAT IT HOLDS
--   One row per music order that contains a song or release (unique(order_id)). The row is created when the
--   fan checks out ('awaiting_payment') and only becomes deliverable ('pending') once the server has verified
--   the Fapshi payment (src/lib/musicOrderPayment.ts). Nothing is ever sent from 'awaiting_payment'.
--
--   token_hash / token_expires_at: the fan's email contains a per-purchase download link. Only the SHA-256 of
--   that link's token is stored, never the token itself, so a database leak yields no usable link. The token is
--   derived (HMAC) from the row id + token_version, so a retry after a crash produces the identical email and
--   the email provider's idempotency key can de-duplicate it; a fan-requested resend bumps token_version, which
--   retires the previous link.
--
-- DELETION BEHAVIOUR (deliberate)
--   order_id references music_orders(id) ON DELETE CASCADE, like music_order_items. This row is delivery plumbing and holds
--   a copy of the buyer's address, not business history: orders, item snapshots (name/price, ON DELETE SET NULL to
--   tracks/releases) and earnings are untouched by this migration, and the record that an email was sent lives in
--   email_delivery_logs (no foreign key). RESTRICT would block deleting an artist account (it cascades to orders);
--   SET NULL would leave orphaned addresses and secrets behind.
--
-- SAFETY
--   * Purely additive: one new table, two new functions (SECURITY INVOKER, search_path pinned). No existing table, column, row, policy or trigger is
--     touched. Dropping the three objects below removes the feature with no trace.
--   * RLS is enabled with NO policies and all table/function privileges are revoked from anon/authenticated:
--     only the service-role key (server code) can read or write it. A fan never queries this table directly.
--   * Idempotent (create ... if not exists / create or replace), same as every migration since 2026-09-12.

create table if not exists music_delivery_emails (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references music_orders(id) on delete cascade,
  -- Snapshot of the address typed at checkout (validated before it is stored). A resend always goes to THIS
  -- address, never to one supplied in the resend request.
  recipient_email text not null,
  locale text not null default 'en' check (locale in ('en', 'fr')),
  -- awaiting_payment : row exists, payment not yet verified server-side. Never deliverable.
  -- pending          : payment verified; waiting for (or retrying) a send.
  -- sending          : claimed by one worker (see claimed_at lease). Another worker may re-claim after the lease.
  -- sent             : the provider accepted the message.
  -- failed           : last attempt failed; retried at next_attempt_at with backoff.
  -- abandoned        : gave up (too many attempts, or the address is suppressed). A fan resend restarts it.
  -- skipped          : nothing deliverable in this order (e.g. the artist disabled downloads on every track).
  status text not null default 'awaiting_payment'
    check (status in ('awaiting_payment', 'pending', 'sending', 'sent', 'failed', 'abandoned', 'skipped')),
  -- attempts only ever increases (it is the claim fence, see claim_music_delivery); attempts_floor marks where the
  -- current delivery cycle started, so "too many attempts" is counted per cycle and a fan resend gets a fresh budget.
  attempts int not null default 0,
  attempts_floor int not null default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  -- attached = every deliverable MP3 was attached; partial = some attached, the rest link-only (20 MB budget);
  -- link_only = nothing attached (all over budget, or the files could not be read).
  attachment_mode text check (attachment_mode in ('attached', 'partial', 'link_only')),
  token_version int not null default 1,
  token_hash text,
  token_expires_at timestamptz,
  provider_message_id text,
  last_error text,
  sent_at timestamptz,
  resend_count int not null default 0,
  last_resend_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Work queue: only rows that can still need a send.
create index if not exists music_delivery_emails_due_idx
  on music_delivery_emails (next_attempt_at)
  where status in ('pending', 'failed', 'sending');

-- Link lookup by the stored hash.
create unique index if not exists music_delivery_emails_token_hash_idx
  on music_delivery_emails (token_hash)
  where token_hash is not null;

alter table music_delivery_emails enable row level security;
-- Privileges are stated explicitly rather than left to this project's default privileges (which DO grant new public
-- tables to anon/authenticated — verified read-only against email_delivery_logs, where anon gets HTTP 200 / 0 rows
-- from RLS rather than "permission denied"). Those defaults grant ALL (including TRUNCATE, REFERENCES, TRIGGER) to
-- service_role too, so service_role is revoked first and then given back ONLY what the server code uses. Same
-- pattern as customer_order_links / customer_push_subscriptions, plus the service_role clean-up.
revoke all on table music_delivery_emails from public, anon, authenticated, service_role;
grant select, insert, update, delete on table music_delivery_emails to service_role;

-- ============================================================================
-- ATOMIC CLAIM
-- Exactly one caller gets the row back; everyone else gets zero rows. A row is claimable when it is due
-- ('pending'/'failed' and next_attempt_at has passed) or when a previous worker died mid-send (status
-- 'sending' and its lease expired). attempts is incremented in the same statement and doubles as the owner's
-- fence: later writes are conditioned on (status = 'sending' and attempts = the value returned here), so a
-- worker whose lease expired and was re-claimed can never overwrite the new owner's result.
-- Rows in 'awaiting_payment' are never returned, whatever the order's payment_status says.
-- ============================================================================
create or replace function claim_music_delivery(p_order_id uuid, p_lease_seconds int default 300)
returns setof music_delivery_emails
language plpgsql
set search_path = public, pg_temp
as $$
begin
  return query
  with claimed as (
    update music_delivery_emails
       set status = 'sending',
           claimed_at = now(),
           attempts = attempts + 1,
           updated_at = now()
     where order_id = p_order_id
       and (
         (status in ('pending', 'failed') and next_attempt_at <= now())
         or (status = 'sending' and claimed_at < now() - make_interval(secs => p_lease_seconds))
       )
    returning *
  )
  select * from claimed;
end;
$$;

-- ============================================================================
-- RESEND RESTART (fan-requested "email me this song again")
-- Only a delivery that already completed or gave up can be restarted, only once per cooldown window, and never
-- sooner than the cooldown after the original send. Bumping token_version AND clearing token_hash retires the
-- previous download link immediately (not merely once the next send overwrites it) and gives the provider a fresh
-- idempotency key. attempts is NOT reset (it is the claim fence); attempts_floor starts a new per-cycle budget.
-- This function never touches the order, payment or earnings.
-- ============================================================================
create or replace function restart_music_delivery(p_order_id uuid, p_cooldown_seconds int default 300)
returns setof music_delivery_emails
language plpgsql
set search_path = public, pg_temp
as $$
begin
  return query
  with restarted as (
    update music_delivery_emails
       set status = 'pending',
           attempts_floor = attempts,
           next_attempt_at = now(),
           claimed_at = null,
           token_version = token_version + 1,
           token_hash = null,
           token_expires_at = null,
           resend_count = resend_count + 1,
           last_resend_at = now(),
           last_error = null,
           updated_at = now()
     where order_id = p_order_id
       and status in ('sent', 'failed', 'abandoned')
       and (last_resend_at is null or last_resend_at < now() - make_interval(secs => p_cooldown_seconds))
       and (sent_at is null or sent_at < now() - make_interval(secs => p_cooldown_seconds))
    returning *
  )
  select * from restarted;
end;
$$;

revoke all on function claim_music_delivery(uuid, int) from public, anon, authenticated;
revoke all on function restart_music_delivery(uuid, int) from public, anon, authenticated;
grant execute on function claim_music_delivery(uuid, int) to service_role;
grant execute on function restart_music_delivery(uuid, int) to service_role;

-- Rollback (feature removal, no other object depends on these):
--   drop function if exists restart_music_delivery(uuid, int);
--   drop function if exists claim_music_delivery(uuid, int);
--   drop table if exists music_delivery_emails;
