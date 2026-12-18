-- VERIFICATION for 2027-01-22_payment_attempts.sql. READ-ONLY (select only). Safe before AND after applying. After: every row says PASS.
select 'table exists' as item, coalesce(to_regclass('public.payment_attempts')::text, 'MISSING') as value,
       case when to_regclass('public.payment_attempts') is not null then 'PASS' else 'FAIL (not applied yet)' end as status
union all
select 'row level security enabled',
       coalesce((select relrowsecurity::text from pg_class where oid = to_regclass('public.payment_attempts')), 'n/a'),
       case when coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.payment_attempts')), false) then 'PASS' else 'FAIL' end
union all
select 'no policy exists (only the server role can use it)',
       (select count(*)::text from pg_policies where schemaname = 'public' and tablename = 'payment_attempts'),
       case when (select count(*) from pg_policies where schemaname = 'public' and tablename = 'payment_attempts') = 0 then 'PASS' else 'FAIL' end
union all
select 'API roles anon / authenticated have no privilege',
       (select count(*)::text from information_schema.role_table_grants where table_schema = 'public' and table_name = 'payment_attempts' and grantee in ('anon', 'authenticated')),
       case when (select count(*) from information_schema.role_table_grants where table_schema = 'public' and table_name = 'payment_attempts' and grantee in ('anon', 'authenticated')) = 0 then 'PASS' else 'FAIL' end
union all
select 'append-only trigger present',
       coalesce((select tgname from pg_trigger where tgrelid = to_regclass('public.payment_attempts') and tgname = 'payment_attempts_no_update' and not tgisinternal), 'MISSING'),
       case when exists (select 1 from pg_trigger where tgrelid = to_regclass('public.payment_attempts') and tgname = 'payment_attempts_no_update' and not tgisinternal) then 'PASS' else 'FAIL' end;
