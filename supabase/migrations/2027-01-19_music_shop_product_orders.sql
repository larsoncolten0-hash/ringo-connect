-- Music & Entertainment: merchandise orders through the existing Shop checkout - PROPOSED, NOT APPLIED. FOR OWNER APPROVAL.
--
-- WHY: create_product_order() refuses any Music & Entertainment profile ('music_profile_not_supported'), because Music used to sell its merch through its own storefront cart. Artists now sell merchandise
-- through the same Shop checkout, product_orders, stock reservation, earnings and payouts as every other category, so that one refusal has to go.
--
-- WHAT IT CHANGES: exactly ONE thing. The function below is a verbatim copy of the CURRENT definition (the one in 2026-11-14_digital_products_foundation.sql, which is the latest; nothing after it redefines it)
-- with the three-line "music_profile_not_supported" check removed. Every other line is identical: quantity and reservation-window checks, the commerce / Fapshi switches, the published / demo / currency gates,
-- the per-phone open-order limit, the atomic stock reservation (and the expired-order release), price and total, the order and item inserts and the digital-file snapshot. The signature, security definer,
-- search_path and the grants are unchanged (service_role only). scripts/tests/musicShop.test.mjs proves the "verbatim except one block" claim against the source file, and
-- scripts/tests/musicShopDb.test.mjs runs the function before and after on a database.
--
-- PRODUCTION PROTECTION (read this): the function installed in Supabase might not be the one in the repository (a hotfix, a manual edit, a migration applied out of order). So this file does NOT overwrite blindly:
-- it first compares the LIVE function with the expected original, strictly: the stored body must be identical to the repository's 2026-11-14 body (line endings aside), it must be security definer with
-- search_path = public, pg_temp, owned and executable only as before (service_role yes; public, anon, authenticated no). If anything differs it raises and replaces NOTHING, so a production change is
-- never silently lost: compare the live definition by hand, then decide. If the live function is already the migrated one (this file ran before) it does nothing. Re-runnable.
--
-- WHAT IT DOES NOT TOUCH: Ringo Protection (it has its own eligibility function and still refuses Music), any music table or function (music_orders, music delivery, music payments), and every other category.
-- Songs and music releases never go through this function: they keep the Music purchase system.
--
-- Read-only check AFTER applying: supabase/support/2027-01-19_music_shop.verify.sql.
-- Rollback: re-apply the function from 2026-11-14_digital_products_foundation.sql section 3 (that file's text IS the original this one is checked against).

begin;

set local lock_timeout = '5s';

-- 1. PRECONDITION: the live function must be exactly the expected original (or already migrated). Nothing is replaced in this block.
do $pre$
declare
  c_fn constant regprocedure := to_regprocedure('public.create_product_order(uuid,uuid,integer,uuid,text,text,text,text,integer)');
  v_body text;
  v_secdef boolean;
  v_config text[];
  -- the repository's original body (2026-11-14_digital_products_foundation.sql, section 3), byte for byte
  v_original constant text := $orig$
declare
  c_max_quantity constant int := 10;
  c_max_open_orders constant int := 3;
  v_settings record; v_profile record; v_product products;
  v_order product_orders; v_item product_order_items;
  v_phone text := btrim(coalesce(p_customer_phone, ''));
  v_currency text; v_subtotal numeric(12,2); v_expired uuid; v_reserved boolean := false;
begin
  if p_quantity is null or p_quantity < 1 then raise exception 'invalid_quantity'; end if;
  if p_quantity > c_max_quantity then raise exception 'quantity_exceeds_max'; end if;
  if p_reservation_minutes is null or p_reservation_minutes < 5 or p_reservation_minutes > 120 then
    raise exception 'invalid_reservation_window';
  end if;

  select commerce_enabled, commerce_commission_rate, fapshi_enabled into v_settings from platform_settings limit 1;
  if not found or v_settings.commerce_enabled is not true or v_settings.commerce_commission_rate is null then
    raise exception 'commerce_disabled';
  end if;
  if v_settings.fapshi_enabled is not true then
    raise exception 'payment_provider_unavailable';
  end if;

  select id, published, is_demo, currency, category, categories into v_profile from profiles where id = p_profile_id;
  if not found or v_profile.published is not true or v_profile.is_demo is true then
    raise exception 'profile_unavailable';
  end if;
  if v_profile.category = 'music_entertainment' or 'music_entertainment' = any(coalesce(v_profile.categories, '{}')) then
    raise exception 'music_profile_not_supported';
  end if;
  v_currency := upper(coalesce(nullif(btrim(v_profile.currency), ''), 'USD'));
  if v_currency <> 'XAF' then
    raise exception 'commerce_currency_unsupported';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_profile_id::text || ':' || v_phone, 0));
  if (select count(*) from product_orders
       where profile_id = p_profile_id and customer_phone = v_phone
         and status = 'awaiting_payment' and expires_at > now()) >= c_max_open_orders then
    raise exception 'too_many_open_orders';
  end if;

  for attempt in 1..2 loop
    update products
       set inventory_count = case when inventory_count is null then null else inventory_count - p_quantity end
     where id = p_product_id and profile_id = p_profile_id
       and available is not false
       and name is not null and btrim(name) <> ''
       and price is not null and price > 0
       and (inventory_count is null or inventory_count >= p_quantity)
    returning * into v_product;
    if found then v_reserved := true; exit; end if;
    if attempt = 1 then
      for v_expired in
        select o.id from product_orders o join product_order_items i on i.order_id = o.id
         where i.product_id = p_product_id and o.status = 'awaiting_payment'
           and o.stock_released_at is null and o.expires_at <= now()
         order by o.expires_at limit 25
      loop
        perform release_product_order_stock(v_expired, 'expired');
      end loop;
    end if;
  end loop;

  if not v_reserved then
    if exists (select 1 from products where id = p_product_id and profile_id = p_profile_id
                and available is not false and name is not null and btrim(name) <> ''
                and price is not null and price > 0) then
      raise exception 'insufficient_stock';
    end if;
    raise exception 'product_unavailable';
  end if;

  v_subtotal := v_product.price * p_quantity;

  insert into product_orders (profile_id, customer_id, customer_name, customer_phone, customer_email,
                              customer_note, currency, subtotal, total, expires_at)
  values (p_profile_id, p_customer_id, btrim(coalesce(p_customer_name, '')), v_phone,
          nullif(btrim(coalesce(p_customer_email, '')), ''), nullif(btrim(coalesce(p_customer_note, '')), ''),
          v_currency, v_subtotal, v_subtotal, now() + make_interval(mins => p_reservation_minutes))
  returning * into v_order;

  -- The only change from the original function: two more columns snapshotted from v_product, both
  -- NULL for a physical product (product_type = 'physical' guarantees v_product.digital_file_path
  -- is already NULL at the table level — see products_physical_no_digital_fields above).
  insert into product_order_items (order_id, product_id, name_snapshot, image_snapshot,
                                   unit_price_snapshot, quantity, line_total,
                                   digital_file_path_snapshot, digital_file_name_snapshot)
  values (v_order.id, v_product.id, left(v_product.name, 300),
          coalesce(nullif(v_product.image_urls[1], ''), nullif(v_product.image_url, '')),
          v_product.price, p_quantity, v_subtotal,
          v_product.digital_file_path, v_product.digital_file_name)
  returning * into v_item;

  return jsonb_build_object('order', to_jsonb(v_order), 'item', to_jsonb(v_item));
end $orig$;
  v_block constant text := $blk$  if v_profile.category = 'music_entertainment' or 'music_entertainment' = any(coalesce(v_profile.categories, '{}')) then
    raise exception 'music_profile_not_supported';
  end if;
$blk$;
  v_expected_new text;
begin
  if c_fn is null then raise exception 'precondition failed: create_product_order is missing (apply 2026-11-14_digital_products_foundation.sql first)'; end if;
  select replace(p.prosrc, E'\r', ''), p.prosecdef, p.proconfig into v_body, v_secdef, v_config from pg_proc p where p.oid = c_fn;
  if position(v_block in v_original) = 0 then raise exception 'internal error: the Music block is not in the embedded original'; end if;
  v_expected_new := replace(v_original, v_block, '');
  if v_body = v_expected_new then
    raise notice 'create_product_order is already the migrated version; nothing to do';
  elsif v_body <> v_original then
    raise exception 'precondition failed: the installed create_product_order differs from the repository original (hotfix or manual edit?). Nothing was changed. Compare pg_get_functiondef with 2026-11-14_digital_products_foundation.sql before deciding.';
  end if;
  if v_secdef is not true then raise exception 'precondition failed: create_product_order is not security definer; nothing was changed'; end if;
  if v_config is null or not (v_config @> array['search_path=public, pg_temp']) then raise exception 'precondition failed: create_product_order does not have search_path = public, pg_temp (found %); nothing was changed', v_config; end if;
  if has_function_privilege('anon', c_fn, 'execute') or has_function_privilege('authenticated', c_fn, 'execute') or has_function_privilege('public', c_fn, 'execute') then
    raise exception 'precondition failed: an API role can already execute create_product_order; nothing was changed';
  end if;
  if not has_function_privilege('service_role', c_fn, 'execute') then raise exception 'precondition failed: service_role cannot execute create_product_order; nothing was changed'; end if;
end $pre$;

-- 2. THE CHANGE: the original function with the three-line Music refusal removed (and nothing else).
create or replace function create_product_order(
  p_profile_id uuid, p_product_id uuid, p_quantity int, p_customer_id uuid,
  p_customer_name text, p_customer_phone text, p_customer_email text, p_customer_note text,
  p_reservation_minutes int default 30)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c_max_quantity constant int := 10;
  c_max_open_orders constant int := 3;
  v_settings record; v_profile record; v_product products;
  v_order product_orders; v_item product_order_items;
  v_phone text := btrim(coalesce(p_customer_phone, ''));
  v_currency text; v_subtotal numeric(12,2); v_expired uuid; v_reserved boolean := false;
begin
  if p_quantity is null or p_quantity < 1 then raise exception 'invalid_quantity'; end if;
  if p_quantity > c_max_quantity then raise exception 'quantity_exceeds_max'; end if;
  if p_reservation_minutes is null or p_reservation_minutes < 5 or p_reservation_minutes > 120 then
    raise exception 'invalid_reservation_window';
  end if;

  select commerce_enabled, commerce_commission_rate, fapshi_enabled into v_settings from platform_settings limit 1;
  if not found or v_settings.commerce_enabled is not true or v_settings.commerce_commission_rate is null then
    raise exception 'commerce_disabled';
  end if;
  if v_settings.fapshi_enabled is not true then
    raise exception 'payment_provider_unavailable';
  end if;

  select id, published, is_demo, currency, category, categories into v_profile from profiles where id = p_profile_id;
  if not found or v_profile.published is not true or v_profile.is_demo is true then
    raise exception 'profile_unavailable';
  end if;
  v_currency := upper(coalesce(nullif(btrim(v_profile.currency), ''), 'USD'));
  if v_currency <> 'XAF' then
    raise exception 'commerce_currency_unsupported';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_profile_id::text || ':' || v_phone, 0));
  if (select count(*) from product_orders
       where profile_id = p_profile_id and customer_phone = v_phone
         and status = 'awaiting_payment' and expires_at > now()) >= c_max_open_orders then
    raise exception 'too_many_open_orders';
  end if;

  for attempt in 1..2 loop
    update products
       set inventory_count = case when inventory_count is null then null else inventory_count - p_quantity end
     where id = p_product_id and profile_id = p_profile_id
       and available is not false
       and name is not null and btrim(name) <> ''
       and price is not null and price > 0
       and (inventory_count is null or inventory_count >= p_quantity)
    returning * into v_product;
    if found then v_reserved := true; exit; end if;
    if attempt = 1 then
      for v_expired in
        select o.id from product_orders o join product_order_items i on i.order_id = o.id
         where i.product_id = p_product_id and o.status = 'awaiting_payment'
           and o.stock_released_at is null and o.expires_at <= now()
         order by o.expires_at limit 25
      loop
        perform release_product_order_stock(v_expired, 'expired');
      end loop;
    end if;
  end loop;

  if not v_reserved then
    if exists (select 1 from products where id = p_product_id and profile_id = p_profile_id
                and available is not false and name is not null and btrim(name) <> ''
                and price is not null and price > 0) then
      raise exception 'insufficient_stock';
    end if;
    raise exception 'product_unavailable';
  end if;

  v_subtotal := v_product.price * p_quantity;

  insert into product_orders (profile_id, customer_id, customer_name, customer_phone, customer_email,
                              customer_note, currency, subtotal, total, expires_at)
  values (p_profile_id, p_customer_id, btrim(coalesce(p_customer_name, '')), v_phone,
          nullif(btrim(coalesce(p_customer_email, '')), ''), nullif(btrim(coalesce(p_customer_note, '')), ''),
          v_currency, v_subtotal, v_subtotal, now() + make_interval(mins => p_reservation_minutes))
  returning * into v_order;

  -- The only change from the original function: two more columns snapshotted from v_product, both
  -- NULL for a physical product (product_type = 'physical' guarantees v_product.digital_file_path
  -- is already NULL at the table level — see products_physical_no_digital_fields above).
  insert into product_order_items (order_id, product_id, name_snapshot, image_snapshot,
                                   unit_price_snapshot, quantity, line_total,
                                   digital_file_path_snapshot, digital_file_name_snapshot)
  values (v_order.id, v_product.id, left(v_product.name, 300),
          coalesce(nullif(v_product.image_urls[1], ''), nullif(v_product.image_url, '')),
          v_product.price, p_quantity, v_subtotal,
          v_product.digital_file_path, v_product.digital_file_name)
  returning * into v_item;

  return jsonb_build_object('order', to_jsonb(v_order), 'item', to_jsonb(v_item));
end $$;

revoke all on function create_product_order(uuid, uuid, int, uuid, text, text, text, text, int) from public, anon, authenticated;
grant execute on function create_product_order(uuid, uuid, int, uuid, text, text, text, text, int) to service_role;

do $$
declare v_def text := pg_get_functiondef('public.create_product_order(uuid,uuid,integer,uuid,text,text,text,text,integer)'::regprocedure);
begin
  if position('music_profile_not_supported' in v_def) > 0 then raise exception 'postcondition failed: the music refusal is still in create_product_order'; end if;
  if position('commerce_currency_unsupported' in v_def) = 0 or position('insufficient_stock' in v_def) = 0 or position('too_many_open_orders' in v_def) = 0 then
    raise exception 'postcondition failed: an expected gate is missing from create_product_order';
  end if;
  if has_function_privilege('anon', 'public.create_product_order(uuid,uuid,integer,uuid,text,text,text,text,integer)', 'execute')
     or has_function_privilege('authenticated', 'public.create_product_order(uuid,uuid,integer,uuid,text,text,text,text,integer)', 'execute') then
    raise exception 'postcondition failed: create_product_order is callable by an API role';
  end if;
end $$;

commit;
