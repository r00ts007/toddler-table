-- Roots Edition — My Kitchen sync table (written 2026-12-08 for account.js in build v19)
--
-- Paste this whole file into Supabase → SQL Editor → New query → Run.
-- Safe to run twice: it only creates what is missing and replaces the four rules.
--
-- What account.js does with this table:
--   select('data').eq('user_id', me)          read my one row
--   upsert({ user_id, data, updated_at })     create or replace my one row (needs user_id as the primary key)
--   delete().eq('user_id', me)                "delete my synced data"
-- One row per signed-in person. Nobody can see or change anyone else's row.

create table if not exists public.roots_user_data (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  -- Keeps one account from filling the free 500 MB database. A family's
  -- settings plus a few dozen own recipes are a few KB; 1 MB is generous.
  constraint roots_user_data_size check (pg_column_size(data) < 1048576)
);

comment on table public.roots_user_data is
  'Roots Edition My Kitchen: one row per signed-in user (favorites, filters, grocery, household, own recipes).';

-- Row Level Security: the public "anon" key in supabase-config.js is safe to
-- publish ONLY because of these rules.
alter table public.roots_user_data enable row level security;

drop policy if exists "read own row"   on public.roots_user_data;
drop policy if exists "insert own row" on public.roots_user_data;
drop policy if exists "update own row" on public.roots_user_data;
drop policy if exists "delete own row" on public.roots_user_data;

create policy "read own row" on public.roots_user_data
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "insert own row" on public.roots_user_data
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "update own row" on public.roots_user_data
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "delete own row" on public.roots_user_data
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Signed-out visitors get nothing at all; signed-in people get only what the
-- rules above allow.
revoke all on table public.roots_user_data from anon;
grant select, insert, update, delete on table public.roots_user_data to authenticated;

-- Check (shows in the results pane): expect rls = true and 4 policies.
select c.relname as table_name,
       c.relrowsecurity as rls,
       (select count(*) from pg_policies p
         where p.schemaname = 'public' and p.tablename = 'roots_user_data') as policies
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'roots_user_data';
