-- Music order access credentials: an order UUID alone must stop being a bearer credential.
--
-- NOT APPLIED. Written for owner review; apply by hand, in order, AFTER 2026-12-12_music_delivery_emails.sql
-- (independent of it technically, but reviewed and approved as one plan). Safe to apply with the application code
-- NOT yet deployed: nothing reads these tables until the matching code ships, and the code treats a missing table
-- as "feature dormant" (legacy behaviour), so the order of SQL-then-code or code-then-SQL both fail safe.
--
-- WHAT IT ADDS (two tables, two functions; nothing existing is altered)
--   music_order_access       one row = "this order is ENFORCED": its receipt, receipt PDF, order detail and audio
--                            need a credential. Created at checkout for every new order (so new orders are strict
--                            from their first second) or when a legacy order's owner completes an email unlock.
--                            An order WITHOUT a row is a legacy order and follows the application's legacy policy
--                            (MUSIC_LEGACY_ORDER_ACCESS: 'open' keeps today's links working until you choose a
--                            sunset; 'unlock' asks for email verification).
--   music_order_access_keys  random credentials, stored only as SHA-256 hashes (a database leak yields nothing
--                            usable). kinds: 'checkout' (given to the buyer's browser at checkout), 'email' (put in
--                            the receipt email link), 'recovery' (issued after an email unlock), 'unlock' (the
--                            single-use 15-minute link a legacy order's owner is emailed). Each can be revoked.
--   request_music_order_unlock()  atomic, rate-limited creation of an unlock key (retires the previous one).
--   redeem_music_order_unlock()   atomic single-use redemption: enforces the order, retires every older
--                            checkout/email/recovery key, and issues the new recovery key.
--
-- DELETION BEHAVIOUR (deliberate)
--   Both tables reference music_orders(id) ON DELETE CASCADE, exactly like music_order_items and
--   music_delivery_emails. These rows are access plumbing, not business history: the historical record of an
--   order is music_orders + music_order_items (name/price snapshots, ON DELETE SET NULL to tracks/releases) +
--   music_sale_earnings, none of which this migration touches, and the record that an email was sent lives in
--   email_delivery_logs, which has no foreign key at all. A RESTRICT or SET NULL here would instead make deleting an
--   artist account (which cascades to orders) fail, or leave orphaned secrets and addresses behind.
--
-- SAFETY
--   * Additive and idempotent (create ... if not exists / create or replace). No existing table, column, row,
--     policy, trigger or function is modified.
--   * RLS on, no policies; every privilege revoked from PUBLIC/anon/authenticated AND service_role, then service_role
--     is given back only what the server code uses (select/insert on access, select/insert/update on keys; no delete,
--     no truncate). Defaults in this project grant ALL to service_role, so the explicit revoke matters.
--   * Functions are SECURITY INVOKER (they run with the caller's rights, so there is no definer-escalation surface),
--     pin search_path, and are executable by service_role only.

create table if not exists music_order_access (
  order_id uuid primary key references music_orders(id) on delete cascade,
  enforced_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists music_order_access_keys (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references music_orders(id) on delete cascade,
  kind text not null check (kind in ('checkout', 'email', 'recovery', 'unlock')),
  -- SHA-256 hex of a 256-bit random key. The key itself is never stored.
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  used_at timestamptz,        -- 'unlock' keys only: set on redemption (single use)
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists music_order_access_keys_order_idx on music_order_access_keys (order_id, kind, created_at desc);

alter table music_order_access enable row level security;
alter table music_order_access_keys enable row level security;
revoke all on table music_order_access from public, anon, authenticated, service_role;
revoke all on table music_order_access_keys from public, anon, authenticated, service_role;
grant select, insert on table music_order_access to service_role;
grant select, insert, update on table music_order_access_keys to service_role;

-- Atomic, rate-limited unlock request. false = refused (too soon / too many today); nothing is recorded then.
-- Serialised per order with an advisory lock, so two simultaneous requests cannot both pass the limit.
create or replace function request_music_order_unlock(
  p_order_id uuid,
  p_key_hash text,
  p_expires_at timestamptz,
  p_min_interval_seconds int default 300,
  p_max_per_day int default 5
)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('music_order_unlock:' || p_order_id::text, 0));

  if exists (
    select 1 from music_order_access_keys
     where order_id = p_order_id and kind = 'unlock'
       and created_at > now() - make_interval(secs => p_min_interval_seconds)
  ) then
    return false;
  end if;

  if (
    select count(*) from music_order_access_keys
     where order_id = p_order_id and kind = 'unlock' and created_at > now() - interval '24 hours'
  ) >= p_max_per_day then
    return false;
  end if;

  -- A newer request retires any earlier, still-unused unlock link.
  update music_order_access_keys set revoked_at = now()
   where order_id = p_order_id and kind = 'unlock' and used_at is null and revoked_at is null;

  insert into music_order_access_keys (order_id, kind, key_hash, expires_at)
  values (p_order_id, 'unlock', p_key_hash, p_expires_at);
  return true;
end;
$$;

-- Atomic single-use redemption of an unlock key for THAT order. true = redeemed: the order is now enforced, every
-- older checkout/email/recovery key is retired, and the new recovery key is stored. false = nothing changed.
create or replace function redeem_music_order_unlock(
  p_order_id uuid,
  p_key_hash text,
  p_new_key_hash text,
  p_new_expires_at timestamptz
)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  update music_order_access_keys set used_at = now()
   where key_hash = p_key_hash and order_id = p_order_id and kind = 'unlock'
     and used_at is null and revoked_at is null and expires_at > now()
  returning id into v_id;

  if v_id is null then
    return false;
  end if;

  insert into music_order_access (order_id) values (p_order_id) on conflict (order_id) do nothing;

  update music_order_access_keys set revoked_at = now()
   where order_id = p_order_id and kind in ('checkout', 'email', 'recovery') and revoked_at is null;

  insert into music_order_access_keys (order_id, kind, key_hash, expires_at)
  values (p_order_id, 'recovery', p_new_key_hash, p_new_expires_at);
  return true;
end;
$$;

revoke all on function request_music_order_unlock(uuid, text, timestamptz, int, int) from public, anon, authenticated;
revoke all on function redeem_music_order_unlock(uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function request_music_order_unlock(uuid, text, timestamptz, int, int) to service_role;
grant execute on function redeem_music_order_unlock(uuid, text, text, timestamptz) to service_role;

-- Rollback (feature removal; legacy behaviour returns immediately, no other object depends on these):
--   drop function if exists redeem_music_order_unlock(uuid, text, text, timestamptz);
--   drop function if exists request_music_order_unlock(uuid, text, timestamptz, int, int);
--   drop table if exists music_order_access_keys;
--   drop table if exists music_order_access;
