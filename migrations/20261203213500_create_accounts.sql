-- Create minimal user profiles and follower graph with row-level security.

create table public.profiles (
  id           text primary key default auth.uid() references auth."user"(id) on delete cascade,
  handle       text not null unique check (handle ~ '^[a-z0-9_]{3,24}$'),
  display_name text not null default '',
  bio          text not null default '',
  created_at   timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "profiles_select_public" on public.profiles
  for select to anon, authenticated
  using (true);

create policy "profiles_insert_own" on public.profiles
  for insert to authenticated
  with check ((select auth.uid()) = id);

create policy "profiles_update_own" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

create policy "profiles_delete_own" on public.profiles
  for delete to authenticated
  using ((select auth.uid()) = id);

grant select on public.profiles to anon, authenticated;
grant insert, update, delete on public.profiles to authenticated;

create table public.follows (
  follower_id  text not null default auth.uid() references public.profiles(id) on delete cascade,
  following_id text not null references public.profiles(id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (follower_id, following_id),
  check (follower_id <> following_id)
);

create index follows_following_idx on public.follows (following_id);

alter table public.follows enable row level security;

create policy "follows_select_public" on public.follows
  for select to anon, authenticated
  using (true);

create policy "follows_insert_own" on public.follows
  for insert to authenticated
  with check ((select auth.uid()) = follower_id);

create policy "follows_delete_own" on public.follows
  for delete to authenticated
  using ((select auth.uid()) = follower_id);

grant select on public.follows to anon, authenticated;
grant insert, delete on public.follows to authenticated;
