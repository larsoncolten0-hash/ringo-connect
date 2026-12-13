-- Artist Appreciation Certificate: the buyer's optional "Name for Appreciation Certificate" - PROPOSED, NOT APPLIED. FOR OWNER APPROVAL.
--
-- WHY: after a verified song purchase the delivery email carries a personalised appreciation certificate. The buyer may choose the name printed on it (a real name, a nickname, or nothing at all
-- for an anonymous certificate). That choice has to be stored between checkout and the moment the email is sent, and no existing column can hold it: customer_name is the buyer's contact name and
-- must never be printed without their say-so, and the order API must not change.
--
-- WHAT IT CHANGES: adds ONE nullable column, music_orders.supporter_name text, with a CHECK that it is at most 40 characters. Nothing else: no table, no index, no default, no backfill, no policy.
-- Every existing order keeps NULL (an anonymous certificate). The application cleans the name on the server before saving it (control / bidirectional characters and anything the certificate fonts cannot draw
-- are removed) and again before drawing it; the CHECK is the last line of defence. RLS is unchanged (music_orders keeps its existing owner policy; the buyer's write goes through a server route that
-- checks the order's access key and writes with the service role).
--
-- SAFE TO DEPLOY BEFORE OR AFTER: until this is applied the certificate is simply anonymous and the name endpoint answers "not available yet". Nothing in checkout, payment or delivery depends on it.
--
-- HOW TO RUN: copy this whole file (open it in VS Code, Ctrl+A, Ctrl+C) into the Supabase SQL editor and run it ONCE as a single script. It is one transaction: if any check refuses, nothing is changed.
-- Re-runnable. Read-only check AFTER: supabase/support/2027-01-20_music_supporter_name.verify.sql.
-- Rollback (only if no buyer has set a name you want to keep): alter table public.music_orders drop constraint if exists music_orders_supporter_name_len; alter table public.music_orders drop column if exists supporter_name;

begin;

set local lock_timeout = '5s';

alter table public.music_orders add column if not exists supporter_name text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'music_orders_supporter_name_len' and conrelid = 'public.music_orders'::regclass) then
    alter table public.music_orders add constraint music_orders_supporter_name_len check (supporter_name is null or char_length(supporter_name) <= 40);
  end if;
end $$;

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'music_orders' and column_name = 'supporter_name' and is_nullable = 'YES' and data_type = 'text') then
    raise exception 'postcondition failed: music_orders.supporter_name was not added as nullable text';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'music_orders_supporter_name_len' and conrelid = 'public.music_orders'::regclass) then
    raise exception 'postcondition failed: the 40-character check was not added';
  end if;
end $$;

commit;
