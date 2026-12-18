-- VERIFICATION for 2027-01-21_church_gifts_one_live_attempt.sql. READ-ONLY (select only). Safe before AND after applying.
-- Before: the duplicates row tells you whether the migration can run (it must be 0). After: every row says PASS.
select 'index exists, unique, partial on (fund_id, payer_phone)' as item,
       coalesce((select indexdef from pg_indexes where schemaname = 'public' and indexname = 'church_gifts_one_live_attempt_idx'), 'MISSING') as value,
       case when exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'church_gifts_one_live_attempt_idx'
                          and indexdef ilike '%unique%' and indexdef ilike '%fund_id%' and indexdef ilike '%payer_phone%' and indexdef ilike '%initiated%' and indexdef ilike '%pending%')
            then 'PASS' else 'FAIL (not applied yet, or not as designed)' end as status
union all
select 'live (initiated/pending) fund + payer-number groups with more than one row (must be 0 for the migration to run)',
       (select count(*)::text from (select 1 from public.church_gifts where status in ('initiated', 'pending') group by fund_id, payer_phone having count(*) > 1) d),
       case when (select count(*) from (select 1 from public.church_gifts where status in ('initiated', 'pending') group by fund_id, payer_phone having count(*) > 1) d) = 0 then 'PASS' else 'FAIL (resolve by hand first)' end
union all
select 'church_gifts row level security still enabled',
       (select relrowsecurity::text from pg_class where oid = 'public.church_gifts'::regclass),
       case when (select relrowsecurity from pg_class where oid = 'public.church_gifts'::regclass) then 'PASS' else 'FAIL' end;
