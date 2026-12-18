-- ============================================================================
-- Ringo Connect - a durable, append-only payment attempt history (monitoring and recovery ledger).
--
-- WHY
--   One order or payment row can only show its LATEST attempt (Music keeps one reference, retired references live only in server logs; plan payments keep a placeholder row). An uncertain
--   start, a lost reference, a retired reference and a recovery each need a permanent record that is never overwritten. This table is that record. It is written BESIDE the existing flows
--   (src/lib/paymentAttempts.ts, best effort and silent): no payment flow reads it to decide anything, so it cannot change a payment, and the application works whether or not it exists.
--
-- WHAT THIS ADDS (additive; nothing existing is altered)
--   public.payment_attempts: one row per event, insert-only (a trigger refuses UPDATE and DELETE). Row level security is ON with NO policy and every grant is revoked from the API roles
--   anon and authenticated: only the service role (the server) can read or write it, so no business user, customer or browser can see financial information.
--   It never holds provider credentials, phone numbers, names, emails or raw provider replies: only ids, the lane, the event and the provider transaction id.
--
-- ROLLBACK: supabase/support/2027-01-22_payment_attempts.rollback.sql   VERIFY: supabase/support/2027-01-22_payment_attempts.verify.sql
-- ============================================================================
create table if not exists public.payment_attempts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  lane text not null,
  subject_id text not null,
  provider text not null default 'fapshi',
  provider_mode text,
  external_id text,
  provider_transaction_id text,
  amount integer,
  currency text,
  event text not null,
  http_status integer,
  note text,
  constraint payment_attempts_lane_check check (lane in ('music', 'shop', 'protection', 'church_gift', 'plan', 'bundle', 'association', 'signup')),
  constraint payment_attempts_event_check check (event in ('started', 'resumed', 'rejected', 'uncertain', 'not_recorded', 'reference_retired', 'confirmed', 'failed', 'recovered', 'needs_review')),
  constraint payment_attempts_mode_check check (provider_mode is null or provider_mode in ('sandbox', 'live')),
  constraint payment_attempts_note_check check (note is null or char_length(note) <= 300)
);

create index if not exists payment_attempts_subject_idx on public.payment_attempts (lane, subject_id, created_at);
create index if not exists payment_attempts_txn_idx on public.payment_attempts (provider_transaction_id) where provider_transaction_id is not null;
create index if not exists payment_attempts_review_idx on public.payment_attempts (created_at) where event in ('uncertain', 'not_recorded', 'needs_review');

alter table public.payment_attempts enable row level security;
revoke all on public.payment_attempts from anon, authenticated;

create or replace function public.payment_attempts_append_only() returns trigger language plpgsql as $fn$
begin
  raise exception 'payment_attempts is append-only';
end $fn$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid = 'public.payment_attempts'::regclass and tgname = 'payment_attempts_no_update' and not tgisinternal) then
    create trigger payment_attempts_no_update before update or delete on public.payment_attempts for each row execute function public.payment_attempts_append_only();
  end if;
end $$;
