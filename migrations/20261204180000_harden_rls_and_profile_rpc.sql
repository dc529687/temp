-- Harden RLS policies, lock client writes on profiles/project_messages,
-- enforce immutable ownership/slug/dimension columns, single entry scene,
-- content size limits, and add single-RTT profile summary & follow list RPCs.

-- 1. Lock profiles deletion to prevent handle-lock bypass.
drop policy if exists "profiles_delete_own" on public.profiles;
revoke delete on public.profiles from authenticated;

-- 2. Harden projects: column-level grants, slug format check, immutable owner/slug/dimension.
alter table public.projects
  drop constraint if exists projects_slug_format_check;
alter table public.projects
  add constraint projects_slug_format_check
  check (slug ~ '^[a-z0-9]{6,24}$');

revoke insert, update on public.projects from authenticated;
grant insert (name, dimension) on public.projects to authenticated;
grant update (name, updated_at) on public.projects to authenticated;

create or replace function public.enforce_project_immutable()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.owner_id is distinct from old.owner_id
     or new.slug is distinct from old.slug
     or new.dimension is distinct from old.dimension then
    raise exception 'IMMUTABLE_PROJECT_COLUMN' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_projects_immutable on public.projects;
create trigger trg_projects_immutable
  before update on public.projects
  for each row
  execute function public.enforce_project_immutable();

revoke all on function public.enforce_project_immutable() from public;

-- 3. Harden project_scenes & project_assets:
--    - Require project ownership in UPDATE WITH CHECK
--    - Forbid changing project_id or owner_id on UPDATE
--    - Cap stored payloads at 85 KB (supports 60 KiB UTF-8 + base64)
--    - Enforce at most one entry scene per project
create or replace function public.enforce_child_immutable()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.project_id is distinct from old.project_id
     or new.owner_id is distinct from old.owner_id then
    raise exception 'IMMUTABLE_PARENT_COLUMN' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_child_immutable() from public;

drop trigger if exists trg_project_scenes_immutable on public.project_scenes;
create trigger trg_project_scenes_immutable
  before update on public.project_scenes
  for each row
  execute function public.enforce_child_immutable();

drop trigger if exists trg_project_assets_immutable on public.project_assets;
create trigger trg_project_assets_immutable
  before update on public.project_assets
  for each row
  execute function public.enforce_child_immutable();

drop policy if exists "project_scenes_update_own" on public.project_scenes;
create policy "project_scenes_update_own" on public.project_scenes
  for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check (
    (select auth.uid()) = owner_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.owner_id = (select auth.uid())
    )
  );

drop policy if exists "project_assets_update_own" on public.project_assets;
create policy "project_assets_update_own" on public.project_assets
  for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check (
    (select auth.uid()) = owner_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id and p.owner_id = (select auth.uid())
    )
  );

alter table public.project_scenes
  drop constraint if exists project_scenes_code_size_check;
alter table public.project_scenes
  add constraint project_scenes_code_size_check
  check (octet_length(code) <= 85000);

alter table public.project_assets
  drop constraint if exists project_assets_content_size_check;
alter table public.project_assets
  add constraint project_assets_content_size_check
  check (octet_length(content) <= 85000);

-- Deduplicate any stray multiple entry scenes before adding partial unique index.
with ranked as (
  select id,
         row_number() over (partition by project_id order by sort_order asc, name asc, id asc) as rn
  from public.project_scenes
  where is_entry = true
)
update public.project_scenes s
set is_entry = false
from ranked r
where s.id = r.id and r.rn > 1;

create unique index if not exists project_scenes_one_entry_uidx
  on public.project_scenes (project_id)
  where (is_entry);

-- Atomic helper for switching a project's entry scene in 1 RTT (respects RLS via security invoker).
create or replace function public.set_entry_scene(p_scene_id uuid)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_project_id uuid;
begin
  select project_id into v_project_id
  from public.project_scenes
  where id = p_scene_id and owner_id = (select auth.uid());

  if v_project_id is null then
    raise exception 'SCENE_NOT_FOUND' using errcode = 'P0002';
  end if;

  update public.project_scenes
  set is_entry = false
  where project_id = v_project_id and is_entry = true and id <> p_scene_id;

  update public.project_scenes
  set is_entry = true, updated_at = now()
  where id = p_scene_id;
end;
$$;

revoke all on function public.set_entry_scene(uuid) from public;
grant execute on function public.set_entry_scene(uuid) to authenticated;

-- 4. Lock project_messages writes to server-side service_role only.
drop policy if exists "project_messages_insert_own" on public.project_messages;
drop policy if exists "project_messages_delete_own" on public.project_messages;
revoke insert, delete on public.project_messages from authenticated;

alter table public.project_messages
  drop constraint if exists project_messages_content_size_check;
alter table public.project_messages
  add constraint project_messages_content_size_check
  check (octet_length(content) <= 45000);

-- 5. Single-RTT public profile summary RPC (replaces profile lookup + 2 HEAD follow counts).
create or replace function public.get_profile_summary(p_handle text)
returns table (
  id text,
  handle text,
  followers_count bigint,
  following_count bigint
)
language sql
stable
set search_path = public
as $$
  select
    p.id,
    p.handle,
    (select count(*) from public.follows f where f.following_id = p.id) as followers_count,
    (select count(*) from public.follows f where f.follower_id = p.id) as following_count
  from public.profiles p
  where p.handle = lower(trim(coalesce(p_handle, '')))
  limit 1;
$$;

revoke all on function public.get_profile_summary(text) from public;
grant execute on function public.get_profile_summary(text) to anon, authenticated;

-- 6. Single-RTT follow list RPC using indexed joins on both branches.
create or replace function public.get_follow_list(p_profile_id text, p_mode text)
returns table (
  id text,
  handle text
)
language plpgsql
stable
set search_path = public
as $$
begin
  if p_mode = 'following' then
    return query
      select p.id, p.handle
      from public.follows f
      join public.profiles p on p.id = f.following_id
      where f.follower_id = p_profile_id
      order by f.created_at desc
      limit 100;
  else
    return query
      select p.id, p.handle
      from public.follows f
      join public.profiles p on p.id = f.follower_id
      where f.following_id = p_profile_id
      order by f.created_at desc
      limit 100;
  end if;
end;
$$;

revoke all on function public.get_follow_list(text, text) from public;
grant execute on function public.get_follow_list(text, text) to anon, authenticated;
