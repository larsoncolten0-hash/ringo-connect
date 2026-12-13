-- Artist shop name - PROPOSED, NOT APPLIED. FOR OWNER APPROVAL.
--
-- WHY: a Music & Entertainment artist's independent shop (/{username}/shop) is called "Merch" by default, and the artist can rename it ("Official Store", "My Collection"...). The name needs a home: one
-- nullable column on profiles. No existing profile or shop field can hold it (the category's catalog label is a fixed default, bio is the artist's own biography). The shop description reuses the
-- existing profile bio, so no description column is added.
--
-- WHAT IT CHANGES: adds profiles.shop_name text NULL and a CHECK that it is at most 40 characters. Nothing else. Every existing profile keeps shop_name NULL (no backfill), and a NULL or blank value
-- shows "Merch". The application trims, strips control characters and validates the name on the server before saving, and React escapes it when displayed; the CHECK is the last line of defence.
-- RLS is unchanged (the existing profiles policies already decide who can read or update a row).
--
-- Re-runnable. Rollback (only if no artist has set a name you want to keep): alter table public.profiles drop constraint if exists profiles_shop_name_len; alter table public.profiles drop column if exists shop_name;
--
-- HOW TO RUN: copy this whole file (open it in VS Code, Ctrl+A, Ctrl+C) into the Supabase SQL editor and run it ONCE as a single script. It is one transaction: if any check refuses, nothing is changed.

begin;

set local lock_timeout = '5s';

alter table public.profiles add column if not exists shop_name text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_shop_name_len' and conrelid = 'public.profiles'::regclass) then
    alter table public.profiles add constraint profiles_shop_name_len check (shop_name is null or char_length(shop_name) <= 40);
  end if;
end $$;

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'shop_name') then
    raise exception 'postcondition failed: profiles.shop_name was not added';
  end if;
end $$;

commit;
