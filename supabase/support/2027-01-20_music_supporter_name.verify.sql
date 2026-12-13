-- VERIFY for 2027-01-20_music_supporter_name.sql - READ-ONLY (a single SELECT, no write). Run once AFTER the migration is applied. Every row must show ok = true.
-- Safe to run before the migration too: the rows that describe the new column then show ok = false, which is how you know it has not run yet.

with
checks(label, expect, actual) as (
  select '01 music_orders.supporter_name exists as nullable text with no default', 'true',
         (select coalesce((data_type = 'text' and is_nullable = 'YES' and column_default is null)::text, 'false') from information_schema.columns where table_schema = 'public' and table_name = 'music_orders' and column_name = 'supporter_name')
  union all select '02 the 40-character constraint exists', 'true',
         (select coalesce((pg_get_constraintdef(c.oid) like '%char_length(supporter_name) <= 40%' and pg_get_constraintdef(c.oid) like '%supporter_name IS NULL%')::text, 'false') from pg_constraint c where c.conname = 'music_orders_supporter_name_len' and c.conrelid = 'public.music_orders'::regclass)
  union all select '03 no stored supporter name is longer than 40 characters (0 expected)', '0',
         (select count(*)::text from public.music_orders o where to_jsonb(o)->>'supporter_name' is not null and char_length(to_jsonb(o)->>'supporter_name') > 40)
  union all select '04 no order has a blank-only supporter name stored (0 expected; blank means an anonymous certificate and is saved as NULL)', '0',
         (select count(*)::text from public.music_orders o where to_jsonb(o)->>'supporter_name' is not null and btrim(to_jsonb(o)->>'supporter_name') = '')
)
select label, expect, actual, (expect = actual) as ok from checks order by label;
