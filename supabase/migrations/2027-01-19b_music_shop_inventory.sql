-- Music & Entertainment: stock tracking (Inventory) for artist shops - PROPOSED, NOT APPLIED. FOR OWNER APPROVAL.
--
-- WHY: the Inventory screens are offered for the categories in INVENTORY_CATEGORIES (src/lib/bookkeeping/decision.ts) and the database repeats the rule inside inv_start_tracking(), which raises
-- category_not_enabled for any other category. Artists now run a Shop with products, so the application list includes music_entertainment; this file widens the ONE database check to match.
--
-- WHAT IT CHANGES: exactly one line inside inv_start_tracking(): the category test now also accepts music_entertainment. Nothing else about the function changes (its ownership checks, locks, idempotency,
-- stock movements), and no other inventory function is touched (they never check the category). It follows 2027-01-15_church_inventory.sql: a guarded text replace of the LIVE definition rather than a copy
-- of the body, so it cannot drift from what is deployed, and it works whether or not the church migration has been applied (it recognises both live forms of the line). If neither expected line is found
-- it raises and changes nothing. An already-widened function is left as it is.
--
-- APPLY THIS BEFORE (or together with) deploying the application change, otherwise an artist who presses "Start tracking" gets category_not_enabled.
-- ORDER: if 2027-01-15_church_inventory.sql is going to be applied too, apply THAT FIRST (it looks for the original line, which this file rewrites). This file works whether or not the church file was applied before it.
-- Re-runnable. Rollback: re-apply the inv_start_tracking definition from 2026-12-04_inventory_stock_control.sql (and 2027-01-15_church_inventory.sql if it was applied).
--
-- HOW TO RUN: copy this whole file (open it in VS Code, Ctrl+A, Ctrl+C) into the Supabase SQL editor and run it ONCE as a single script. It is one transaction: if any check refuses, nothing is changed.

begin;

set local lock_timeout = '5s';

do $mig$
declare
  v_oid regprocedure := to_regprocedure('public.inv_start_tracking(uuid,uuid,uuid,integer,integer,uuid)');
  v_def text;
  v_new text;
  -- the two forms the line can have today: the original, and the one 2027-01-15_church_inventory.sql writes
  v_old_a constant text := $a$select (p.category = 'business_ecommerce' or 'business_ecommerce' = any (coalesce(p.categories, '{}'::text[]))) into v_cat$a$;
  v_new_a constant text := $b$select (p.category in ('business_ecommerce', 'music_entertainment') or coalesce(p.categories, '{}'::text[]) && array['business_ecommerce', 'music_entertainment']) into v_cat$b$;
  v_old_b constant text := $c$select (p.category in ('business_ecommerce', 'church_ministries') or coalesce(p.categories, '{}'::text[]) && array['business_ecommerce', 'church_ministries']) into v_cat$c$;
  v_new_b constant text := $d$select (p.category in ('business_ecommerce', 'church_ministries', 'music_entertainment') or coalesce(p.categories, '{}'::text[]) && array['business_ecommerce', 'church_ministries', 'music_entertainment']) into v_cat$d$;
begin
  if v_oid is null then raise exception 'precondition failed: inv_start_tracking is missing (apply 2026-12-04_inventory_stock_control.sql first)'; end if;
  v_def := pg_get_functiondef(v_oid);
  if position('''music_entertainment''' in v_def) > 0 then return; end if; -- already widened
  v_new := replace(replace(v_def, v_old_a, v_new_a), v_old_b, v_new_b);
  if v_new = v_def then raise exception 'precondition failed: the expected category line was not found in inv_start_tracking; nothing was changed'; end if;
  execute v_new;
end $mig$;

do $$
begin
  if position('''music_entertainment''' in pg_get_functiondef('public.inv_start_tracking(uuid,uuid,uuid,integer,integer,uuid)'::regprocedure)) = 0 then raise exception 'postcondition failed: the function was not widened'; end if;
  if has_function_privilege('anon', 'public.inv_start_tracking(uuid,uuid,uuid,integer,integer,uuid)', 'execute') or has_function_privilege('authenticated', 'public.inv_start_tracking(uuid,uuid,uuid,integer,integer,uuid)', 'execute') then
    raise exception 'postcondition failed: the function is callable by an API role';
  end if;
end $$;

commit;
