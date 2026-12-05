-- Additive migration for BYO-Agent PATs, Live Sync, Public Games, and Avatar Color.
-- No destructive drops, no descriptions, single username = display name.

create table if not exists public.api_tokens (
  id           uuid primary key default gen_random_uuid(),
  owner_id     text not null references public.profiles(id) on delete cascade,
  name         text not null default 'Agent key' check (char_length(trim(name)) between 1 and 60 and char_length(name) <= 60),
  token_prefix text not null check (char_length(token_prefix) between 8 and 16),
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  last_used_at timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now()
);

create index if not exists api_tokens_owner_active_idx
  on public.api_tokens (owner_id, created_at desc)
  where (revoked_at is null);

alter table public.api_tokens enable row level security;
revoke all on table public.api_tokens from public, anon, authenticated;

alter table public.profiles
  add column if not exists avatar_color text not null default '';

alter table public.projects
  add column if not exists thumbnail text not null default '',
  add column if not exists published_at timestamptz;

alter table public.projects
  drop constraint if exists projects_status_check;
alter table public.projects
  add constraint projects_status_check
  check (status in ('draft', 'private', 'published'));

alter table public.projects
  drop constraint if exists projects_thumbnail_size_check;
alter table public.projects
  add constraint projects_thumbnail_size_check
  check (octet_length(thumbnail) <= 150000);

alter table public.projects
  drop constraint if exists projects_name_raw_len_check;
alter table public.projects
  add constraint projects_name_raw_len_check
  check (char_length(name) <= 60);

alter table public.project_scenes
  drop constraint if exists project_scenes_name_raw_len_check;
alter table public.project_scenes
  add constraint project_scenes_name_raw_len_check
  check (char_length(name) <= 60);

alter table public.project_assets
  drop constraint if exists project_assets_name_raw_len_check;
alter table public.project_assets
  add constraint project_assets_name_raw_len_check
  check (char_length(name) <= 60);

create index if not exists projects_published_recent_idx
  on public.projects (published_at desc nulls last, updated_at desc)
  where (status = 'published');

create index if not exists projects_owner_published_idx
  on public.projects (owner_id, published_at desc nulls last)
  where (status = 'published');

drop function if exists public.get_project_sync_head(uuid);

create or replace function public.get_project_sync_head(p_project_id uuid)
returns table (
  name              text,
  status            text,
  updated_at        timestamptz,
  scenes_updated_at timestamptz,
  scene_count       integer,
  assets_updated_at timestamptz,
  asset_count       integer
)
language sql
stable
set search_path = public
as $$
  select
    p.name,
    p.status,
    p.updated_at,
    coalesce((select max(s.updated_at) from public.project_scenes s where s.project_id = p.id), p.updated_at) as scenes_updated_at,
    (select count(*)::int from public.project_scenes s where s.project_id = p.id) as scene_count,
    coalesce((select max(a.updated_at) from public.project_assets a where a.project_id = p.id), p.updated_at) as assets_updated_at,
    (select count(*)::int from public.project_assets a where a.project_id = p.id) as asset_count
  from public.projects p
  where p.id = p_project_id
    and p.owner_id = (select auth.uid())
  limit 1;
$$;

revoke all on function public.get_project_sync_head(uuid) from public;
grant execute on function public.get_project_sync_head(uuid) to authenticated;

drop function if exists public.publish_project(uuid, boolean, text);
drop function if exists public.publish_project(uuid, text, text);

create or replace function public.publish_project(
  p_project_id uuid,
  p_status     text default 'published',
  p_thumbnail  text default null
)
returns table (
  id           uuid,
  slug         text,
  status       text,
  published_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       text := (select auth.uid());
  v_status    text := lower(trim(coalesce(p_status, 'published')));
  v_has_scene boolean;
  v_thumb     text;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  if v_status not in ('draft', 'private', 'published') then
    raise exception 'INVALID_STATUS' using errcode = '22023';
  end if;
  if not exists (select 1 from public.projects p where p.id = p_project_id and p.owner_id = v_uid) then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_status = 'published' then
    select exists (
      select 1 from public.project_scenes s
      where s.project_id = p_project_id and s.owner_id = v_uid and char_length(trim(s.code)) > 0
    ) into v_has_scene;
    if not v_has_scene then
      raise exception 'EMPTY_PROJECT' using errcode = '22023';
    end if;
  end if;

  v_thumb := case
    when p_thumbnail is null then null
    when p_thumbnail = '' then ''
    when p_thumbnail ~* '^data:image/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=\s]+$'
         and octet_length(p_thumbnail) <= 150000 then p_thumbnail
    else null
  end;

  return query
    update public.projects p
    set
      status       = v_status,
      thumbnail    = coalesce(v_thumb, p.thumbnail),
      published_at = case when v_status in ('published', 'private') then coalesce(p.published_at, now()) else p.published_at end,
      updated_at   = now()
    where p.id = p_project_id and p.owner_id = v_uid
    returning p.id, p.slug, p.status, p.published_at;
end;
$$;

revoke all on function public.publish_project(uuid, text, text) from public;
grant execute on function public.publish_project(uuid, text, text) to authenticated;

drop function if exists public.get_published_games(text, text, text, integer, integer);

create or replace function public.get_published_games(
  p_query     text default '',
  p_dimension text default '',
  p_handle    text default '',
  p_limit     integer default 24,
  p_offset    integer default 0
)
returns table (
  slug           text,
  name           text,
  dimension      text,
  thumbnail      text,
  published_at   timestamptz,
  updated_at     timestamptz,
  creator_handle text,
  creator_color  text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    p.slug,
    p.name,
    p.dimension,
    p.thumbnail,
    p.published_at,
    p.updated_at,
    pr.handle as creator_handle,
    pr.avatar_color as creator_color
  from public.projects p
  join public.profiles pr on pr.id = p.owner_id
  where p.status = 'published'
    and (coalesce(trim(p_dimension), '') = '' or p.dimension = lower(trim(p_dimension)))
    and (coalesce(trim(p_handle), '') = '' or pr.handle = lower(trim(p_handle)))
    and (
      coalesce(trim(p_query), '') = ''
      or p.name ilike '%' || trim(p_query) || '%'
      or pr.handle ilike '%' || trim(p_query) || '%'
    )
  order by coalesce(p.published_at, p.updated_at) desc, p.id desc
  limit least(greatest(coalesce(p_limit, 24), 1), 60)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.get_published_games(text, text, text, integer, integer) from public;
grant execute on function public.get_published_games(text, text, text, integer, integer) to anon, authenticated;

drop function if exists public.get_playable_game(text);

create or replace function public.get_playable_game(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid text := (select auth.uid());
  v_row record;
  v_scenes jsonb;
  v_assets jsonb;
  v_following boolean := false;
begin
  select
    p.id, p.slug, p.name, p.dimension, p.status, p.thumbnail, p.published_at, p.updated_at, p.owner_id,
    pr.handle as creator_handle, pr.avatar_color as creator_color
  into v_row
  from public.projects p
  join public.profiles pr on pr.id = p.owner_id
  where p.slug = lower(trim(coalesce(p_slug, '')))
    and (p.status = 'published' or (v_uid is not null and p.owner_id = v_uid))
  limit 1;

  if v_row.id is null then return null; end if;

  select coalesce(jsonb_agg(
    jsonb_build_object('name', s.name, 'is_entry', s.is_entry, 'code', s.code)
    order by s.sort_order asc, s.name asc
  ), '[]'::jsonb) into v_scenes
  from public.project_scenes s where s.project_id = v_row.id;

  select coalesce(jsonb_agg(
    jsonb_build_object('name', a.name, 'kind', a.kind, 'content', a.content)
    order by a.name asc
  ), '[]'::jsonb) into v_assets
  from public.project_assets a where a.project_id = v_row.id;

  if v_uid is not null and v_uid <> v_row.owner_id then
    select exists (
      select 1 from public.follows f where f.follower_id = v_uid and f.following_id = v_row.owner_id
    ) into v_following;
  end if;

  return jsonb_build_object(
    'slug', v_row.slug,
    'name', v_row.name,
    'dimension', v_row.dimension,
    'status', v_row.status,
    'thumbnail', v_row.thumbnail,
    'published_at', v_row.published_at,
    'updated_at', v_row.updated_at,
    'creator', jsonb_build_object(
      'id', v_row.owner_id,
      'handle', v_row.creator_handle,
      'avatar_color', v_row.creator_color,
      'is_following', v_following
    ),
    'scenes', v_scenes,
    'assets', v_assets
  );
end;
$$;

revoke all on function public.get_playable_game(text) from public;
grant execute on function public.get_playable_game(text) to anon, authenticated;

drop function if exists public.get_channel_summary(text);

create or replace function public.get_channel_summary(p_handle text)
returns table (
  id              text,
  handle          text,
  avatar_color    text,
  games_count     bigint,
  followers_count bigint,
  following_count bigint,
  is_following    boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    p.id,
    p.handle,
    p.avatar_color,
    (select count(*) from public.projects pr where pr.owner_id = p.id and pr.status = 'published') as games_count,
    (select count(*) from public.follows f where f.following_id = p.id) as followers_count,
    (select count(*) from public.follows f where f.follower_id = p.id) as following_count,
    case
      when (select auth.uid()) is null or (select auth.uid()) = p.id then false
      else exists (
        select 1 from public.follows f
        where f.follower_id = (select auth.uid()) and f.following_id = p.id
      )
    end as is_following
  from public.profiles p
  where p.handle = lower(trim(coalesce(p_handle, '')))
  limit 1;
$$;

revoke all on function public.get_channel_summary(text) from public;
grant execute on function public.get_channel_summary(text) to anon, authenticated;

drop function if exists public.update_own_avatar_color(text);

create or replace function public.update_own_avatar_color(p_color text)
returns table (id text, handle text, avatar_color text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid text := (select auth.uid());
  v_col text := lower(trim(coalesce(p_color, '')));
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED' using errcode = '42501'; end if;
  if v_col <> '' and v_col !~ '^[a-z0-9_-]{1,24}$' then
    raise exception 'INVALID_COLOR' using errcode = '22023';
  end if;
  return query
    update public.profiles p set avatar_color = v_col
    where p.id = v_uid
    returning p.id, p.handle, p.avatar_color;
end;
$$;

revoke all on function public.update_own_avatar_color(text) from public;
grant execute on function public.update_own_avatar_color(text) to authenticated;

drop function if exists public.get_follow_list_v2(text, text);

create or replace function public.get_follow_list_v2(p_profile_id text, p_mode text)
returns table (
  id           text,
  handle       text,
  avatar_color text,
  is_following boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid text := (select auth.uid());
begin
  if p_mode = 'following' then
    return query
      select p.id, p.handle, p.avatar_color,
        case when v_uid is null or v_uid = p.id then false
          else exists (select 1 from public.follows f2 where f2.follower_id = v_uid and f2.following_id = p.id)
        end as is_following
      from public.follows f
      join public.profiles p on p.id = f.following_id
      where f.follower_id = p_profile_id
      order by f.created_at desc limit 100;
  else
    return query
      select p.id, p.handle, p.avatar_color,
        case when v_uid is null or v_uid = p.id then false
          else exists (select 1 from public.follows f2 where f2.follower_id = v_uid and f2.following_id = p.id)
        end as is_following
      from public.follows f
      join public.profiles p on p.id = f.follower_id
      where f.following_id = p_profile_id
      order by f.created_at desc limit 100;
  end if;
end;
$$;

revoke all on function public.get_follow_list_v2(text, text) from public;
grant execute on function public.get_follow_list_v2(text, text) to anon, authenticated;
