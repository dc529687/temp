-- Create owner-scoped tables for Studio scenes, assets, and AI chat history.

create table public.project_scenes (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  owner_id   text not null default auth.uid() references public.profiles(id) on delete cascade,
  name       text not null check (char_length(trim(name)) between 1 and 60),
  sort_order integer not null default 0,
  is_entry   boolean not null default false,
  config     jsonb not null default '{}'::jsonb,
  code       text not null default '',
  updated_at timestamptz not null default now(),
  unique (project_id, name)
);

create index project_scenes_project_idx on public.project_scenes (project_id, sort_order, name);
create index project_scenes_owner_idx on public.project_scenes (owner_id);

alter table public.project_scenes enable row level security;

create policy "project_scenes_select_own" on public.project_scenes
  for select to authenticated
  using ((select auth.uid()) = owner_id);

create policy "project_scenes_insert_own" on public.project_scenes
  for insert to authenticated
  with check (
    (select auth.uid()) = owner_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.owner_id = (select auth.uid())
    )
  );

create policy "project_scenes_update_own" on public.project_scenes
  for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

create policy "project_scenes_delete_own" on public.project_scenes
  for delete to authenticated
  using ((select auth.uid()) = owner_id);

grant select, insert, update, delete on public.project_scenes to authenticated;

create table public.project_assets (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  owner_id   text not null default auth.uid() references public.profiles(id) on delete cascade,
  name       text not null check (char_length(trim(name)) between 1 and 60),
  kind       text not null check (kind in ('sprite', 'sound', 'data', 'script', 'material')),
  content    text not null default '',
  updated_at timestamptz not null default now(),
  unique (project_id, name)
);

create index project_assets_project_idx on public.project_assets (project_id, kind, name);
create index project_assets_owner_idx on public.project_assets (owner_id);

alter table public.project_assets enable row level security;

create policy "project_assets_select_own" on public.project_assets
  for select to authenticated
  using ((select auth.uid()) = owner_id);

create policy "project_assets_insert_own" on public.project_assets
  for insert to authenticated
  with check (
    (select auth.uid()) = owner_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.owner_id = (select auth.uid())
    )
  );

create policy "project_assets_update_own" on public.project_assets
  for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

create policy "project_assets_delete_own" on public.project_assets
  for delete to authenticated
  using ((select auth.uid()) = owner_id);

grant select, insert, update, delete on public.project_assets to authenticated;

create table public.project_messages (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects(id) on delete cascade,
  owner_id     text not null default auth.uid() references public.profiles(id) on delete cascade,
  role         text not null check (role in ('user', 'assistant')),
  content      text not null,
  tool_summary jsonb not null default '[]'::jsonb,
  created_at   timestamptz not null default now()
);

create index project_messages_project_idx on public.project_messages (project_id, created_at);
create index project_messages_owner_idx on public.project_messages (owner_id);

alter table public.project_messages enable row level security;

create policy "project_messages_select_own" on public.project_messages
  for select to authenticated
  using ((select auth.uid()) = owner_id);

create policy "project_messages_insert_own" on public.project_messages
  for insert to authenticated
  with check (
    (select auth.uid()) = owner_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.owner_id = (select auth.uid())
    )
  );

create policy "project_messages_delete_own" on public.project_messages
  for delete to authenticated
  using ((select auth.uid()) = owner_id);

grant select, insert, delete on public.project_messages to authenticated;
