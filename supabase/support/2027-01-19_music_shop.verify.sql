-- VERIFY for the artist-shop migrations (2027-01-19_music_shop_product_orders.sql, 2027-01-19b_music_shop_inventory.sql, 2027-01-19c_music_shop_name.sql) - READ-ONLY (two SELECTs, no write).
-- Run once AFTER the three migrations are applied. In the first result every row must show ok = true. The second result is information to read (not pass/fail).
-- (The shop_name rows read the column through to_jsonb, so this runs even before migration 3 has added it.)
-- Safe to run at any time, before or after: before the migrations the rows that describe the new behaviour show ok = false, which is how you know the migration has not run yet.

-- Result 1: checks
with
fn(def, src, secdef, cfg) as (
  select pg_get_functiondef(p.oid), p.prosrc, p.prosecdef, p.proconfig from pg_proc p where p.oid = to_regprocedure('public.create_product_order(uuid,uuid,integer,uuid,text,text,text,text,integer)')
),
inv(def, secdef, cfg) as (
  select pg_get_functiondef(p.oid), p.prosecdef, p.proconfig from pg_proc p where p.oid = to_regprocedure('public.inv_start_tracking(uuid,uuid,uuid,integer,integer,uuid)')
),
checks(label, expect, actual) as (
  -- create_product_order(): definition and privileges
  select '01 create_product_order exists with the original 9-argument signature', 'true',
         (select (to_regprocedure('public.create_product_order(uuid,uuid,integer,uuid,text,text,text,text,integer)') is not null)::text)
  union all select '02 the Music refusal is gone from create_product_order', 'true',
         (select (src not like '%music_profile_not_supported%')::text from fn)
  union all select '03 every other gate is still in create_product_order (commerce, Fapshi, profile, demo, currency, open-order limit, stock, quantity, lock)', 'true',
         (select (src like '%commerce_disabled%' and src like '%payment_provider_unavailable%' and src like '%profile_unavailable%' and src like '%commerce_currency_unsupported%'
                  and src like '%too_many_open_orders%' and src like '%insufficient_stock%' and src like '%product_unavailable%' and src like '%invalid_quantity%'
                  and src like '%quantity_exceeds_max%' and src like '%pg_advisory_xact_lock%' and src like '%is_demo%' and src like '%published%')::text from fn)
  union all select '04 create_product_order is security definer with search_path = public, pg_temp', 'true',
         (select (secdef and cfg @> array['search_path=public, pg_temp'])::text from fn)
  union all select '05 create_product_order is executable by no API role (0 expected: anon, authenticated; this also detects a privilege inherited from PUBLIC)', '0',
         (select count(*)::text from unnest(array['anon', 'authenticated']) r where has_function_privilege(r, 'public.create_product_order(uuid,uuid,integer,uuid,text,text,text,text,integer)', 'execute'))
  union all select '06 create_product_order is executable by service_role', 'true',
         (select has_function_privilege('service_role', 'public.create_product_order(uuid,uuid,integer,uuid,text,text,text,text,integer)', 'execute')::text)
  -- Music merchandise order eligibility (what can be checked without creating an order)
  union all select '07 the platform switches a shop order needs are on (commerce_enabled, a commission rate, fapshi_enabled)', 'true',
         (select coalesce((commerce_enabled is true and commerce_commission_rate is not null and fapshi_enabled is true)::text, 'false') from platform_settings limit 1)
  union all select '08 the Music profile gate no longer exists but the published / demo / XAF gates do (profile checks come before the stock reservation)', 'true',
         (select (src not like '%music_entertainment%' and position('profile_unavailable' in src) > 0 and position('commerce_currency_unsupported' in src) > position('profile_unavailable' in src))::text from fn)
  -- inventory eligibility
  union all select '09 inv_start_tracking accepts music_entertainment', 'true',
         (select (def like '%''music_entertainment''%')::text from inv)
  union all select '10 it still accepts business_ecommerce', 'true',
         (select (def like '%''business_ecommerce''%')::text from inv)
  union all select '11 it still raises category_not_enabled for any other category', 'true',
         (select (def like '%category_not_enabled%')::text from inv)
  union all select '12 it does not name any other category (restaurant, events, beauty, professional services, other)', 'true',
         (select (def not like '%restaurant_food%' and def not like '%events_experiences%' and def not like '%beauty_wellness%' and def not like '%professional_services%' and def not like '%''other''%')::text from inv)
  union all select '13 inv_start_tracking is executable by no API role (0 expected) and is security definer with a fixed search_path', '0|true',
         (select (select count(*)::text from unnest(array['anon', 'authenticated']) r where has_function_privilege(r, 'public.inv_start_tracking(uuid,uuid,uuid,integer,integer,uuid)', 'execute')) || '|' || (select (secdef and cfg is not null)::text from inv))
  -- profiles.shop_name
  union all select '14 profiles.shop_name exists as nullable text with no default', 'true',
         (select coalesce((data_type = 'text' and is_nullable = 'YES' and column_default is null)::text, 'false') from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'shop_name')
  union all select '15 the 40-character constraint exists', 'true',
         (select coalesce((pg_get_constraintdef(c.oid) like '%char_length(shop_name) <= 40%' and pg_get_constraintdef(c.oid) like '%shop_name IS NULL%')::text, 'false') from pg_constraint c where c.conname = 'profiles_shop_name_len' and c.conrelid = 'public.profiles'::regclass)
  union all select '16 no stored shop name is longer than 40 characters (0 expected)', '0',
         (select count(*)::text from public.profiles p where to_jsonb(p)->>'shop_name' is not null and char_length(to_jsonb(p)->>'shop_name') > 40)
  union all select '17 no profile has a blank-only shop name stored (0 expected; blank means "Merch" and is saved as NULL)', '0',
         (select count(*)::text from public.profiles p where to_jsonb(p)->>'shop_name' is not null and btrim(to_jsonb(p)->>'shop_name') = '')
)
select label, expect, actual, (expect = actual) as ok from checks order by label;

-- Result 2: information (read it; not pass/fail)
select 'inv_start_tracking also names church_ministries (true if 2027-01-15_church_inventory.sql was applied)' as what,
       (select (def like '%''church_ministries''%')::text from (select pg_get_functiondef('public.inv_start_tracking(uuid,uuid,uuid,integer,integer,uuid)'::regprocedure) def) x) as value
union all select 'profiles with a custom shop_name', (select count(*)::text from public.profiles p where to_jsonb(p)->>'shop_name' is not null)
union all select 'published Music & Entertainment profiles', (select count(*)::text from public.profiles where published and (category = 'music_entertainment' or 'music_entertainment' = any (coalesce(categories, '{}'::text[]))))
union all select '  of which not in XAF (the Shop checkout is XAF only)', (select count(*)::text from public.profiles where published and (category = 'music_entertainment' or 'music_entertainment' = any (coalesce(categories, '{}'::text[]))) and upper(coalesce(nullif(btrim(currency), ''), 'USD')) <> 'XAF')
union all select 'platform_settings: commerce_enabled / commission rate / fapshi_enabled', (select concat_ws(' / ', commerce_enabled::text, commerce_commission_rate::text, fapshi_enabled::text) from platform_settings limit 1);
