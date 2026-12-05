-- Additive migration: per-game leaderboard enable/disable toggle, account high scores,
-- real user played-game history with public/private privacy, and player playtime analytics.

alter table public.projects
  add column if not exists leaderboard_enabled boolean not null default true;

alter table public.profiles
  add column if not exists history_public boolean not null default false;

create table if not exists public.user_game_history (
  user_id            text not null references public.profiles(id) on delete cascade,
  project_id         uuid not null references public.projects(id) on delete cascade,
  play_count         integer not null default 0 check (play_count >= 0),
  total_play_seconds integer not null default 0 check (total_play_seconds >= 0),
  best_score         numeric check (best_score is null or (best_score >= -1000000000000 and best_score <= 1000000000000)),
  first_played_at    timestamptz not null default now(),
  last_played_at     timestamptz not null default now(),
  primary key (user_id, project_id)
);

create index if not exists user_game_history_user_recent_idx
  on public.user_game_history (user_id, last_played_at desc);

alter table public.user_game_history enable row level security;
revoke all on table public.user_game_history from public, anon, authenticated;

-- Backfill existing personal high scores into account game history without creating fake plays.
insert into public.user_game_history (user_id, project_id, play_count, total_play_seconds, best_score, first_played_at, last_played_at)
select s.user_id, s.project_id, 1, 0, s.score, s.updated_at, s.updated_at
from public.project_scores s
on conflict (user_id, project_id) do update
  set best_score = greatest(coalesce(public.user_game_history.best_score, excluded.best_score), excluded.best_score);

-- ---------- Studio Leaderboard Toggle ----------
drop function if exists public.set_project_leaderboard(uuid, boolean);

create or replace function public.set_project_leaderboard(
  p_project_id uuid,
  p_enabled    boolean
)
returns table (
  id                  uuid,
  leaderboard_enabled boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid text := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  return query
    update public.projects p
    set leaderboard_enabled = coalesce(p_enabled, false), updated_at = now()
    where p.id = p_project_id and p.owner_id = v_uid
    returning p.id, p.leaderboard_enabled;
end;
$$;

revoke all on function public.set_project_leaderboard(uuid, boolean) from public;
grant execute on function public.set_project_leaderboard(uuid, boolean) to authenticated;

-- ---------- Updated Studio Sync Head (includes leaderboard_enabled) ----------
drop function if exists public.get_project_sync_head(uuid);

create or replace function public.get_project_sync_head(p_project_id uuid)
returns table (
  name                text,
  status              text,
  leaderboard_enabled boolean,
  updated_at          timestamptz,
  scenes_updated_at   timestamptz,
  scene_count         integer,
  assets_updated_at   timestamptz,
  asset_count         integer
)
language sql
stable
set search_path = ''
as $$
  select
    p.name,
    p.status,
    p.leaderboard_enabled,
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

-- ---------- History Privacy Toggle ----------
drop function if exists public.set_history_visibility(boolean);

create or replace function public.set_history_visibility(p_public boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid text := (select auth.uid());
  v_out boolean := false;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  update public.profiles p
  set history_public = coalesce(p_public, false)
  where p.id = v_uid
  returning p.history_public into v_out;
  return coalesce(v_out, false);
end;
$$;

revoke all on function public.set_history_visibility(boolean) from public;
grant execute on function public.set_history_visibility(boolean) to authenticated;

-- ---------- Real Playtime & Play History Heartbeat ----------
drop function if exists public.record_user_play_heartbeat(uuid, integer, boolean);

create or replace function public.record_user_play_heartbeat(
  p_project_id     uuid,
  p_delta_seconds  integer default 0,
  p_is_new_session boolean default false
)
returns table (
  play_count         integer,
  total_play_seconds integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     text := (select auth.uid());
  v_delta   integer := least(greatest(coalesce(p_delta_seconds, 0), 0), 60);
  v_prev_at timestamptz;
  v_elapsed integer;
  v_inc     integer := case when coalesce(p_is_new_session, false) then 1 else 0 end;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid) then
    return;
  end if;
  if not exists (
    select 1 from public.projects p
    where p.id = p_project_id and (p.status = 'published' or p.owner_id = v_uid)
  ) then
    return;
  end if;

  select h.last_played_at into v_prev_at
  from public.user_game_history h
  where h.user_id = v_uid and h.project_id = p_project_id;

  if v_prev_at is not null and not coalesce(p_is_new_session, false) then
    v_elapsed := greatest(0, floor(extract(epoch from (now() - v_prev_at)))::integer + 2);
    v_delta := least(v_delta, v_elapsed);
  end if;

  return query
    insert into public.user_game_history (user_id, project_id, play_count, total_play_seconds, first_played_at, last_played_at)
    values (v_uid, p_project_id, greatest(1, v_inc), v_delta, now(), now())
    on conflict (user_id, project_id)
    do update set
      play_count         = public.user_game_history.play_count + v_inc,
      total_play_seconds = public.user_game_history.total_play_seconds + v_delta,
      last_played_at     = now()
    returning public.user_game_history.play_count, public.user_game_history.total_play_seconds;
end;
$$;

revoke all on function public.record_user_play_heartbeat(uuid, integer, boolean) from public;
grant execute on function public.record_user_play_heartbeat(uuid, integer, boolean) to authenticated;

-- ---------- Account High Score + Game Leaderboard Submission ----------
drop function if exists public.submit_project_score(uuid, numeric);

create or replace function public.submit_project_score(
  p_project_id uuid,
  p_score      numeric
)
returns table (
  score                numeric,
  leaderboard_score    numeric,
  rank                 bigint,
  improved             boolean,
  leaderboard_improved boolean,
  leaderboard_enabled  boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid           text := (select auth.uid());
  v_lb_enabled    boolean := false;
  v_prev_lb       numeric;
  v_prev_acct     numeric;
  v_acct_best     numeric;
  v_lb_best       numeric := null;
  v_acct_improved boolean := false;
  v_lb_improved   boolean := false;
  v_rank          bigint := null;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid) then
    raise exception 'PROFILE_REQUIRED' using errcode = '42501';
  end if;
  if p_score is null or p_score < -1000000000000 or p_score > 1000000000000 then
    raise exception 'INVALID_SCORE' using errcode = '22023';
  end if;

  select p.leaderboard_enabled into v_lb_enabled
  from public.projects p
  where p.id = p_project_id and (p.status = 'published' or p.owner_id = v_uid)
  limit 1;

  if v_lb_enabled is null then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select h.best_score into v_prev_acct
  from public.user_game_history h
  where h.user_id = v_uid and h.project_id = p_project_id;

  select s.score into v_prev_lb
  from public.project_scores s
  where s.project_id = p_project_id and s.user_id = v_uid;

  if v_prev_acct is null or p_score > v_prev_acct then
    v_acct_improved := true;
    v_acct_best := p_score;
  else
    v_acct_best := v_prev_acct;
  end if;

  -- Always save the user's highest score to their account history.
  insert into public.user_game_history (user_id, project_id, play_count, total_play_seconds, best_score, first_played_at, last_played_at)
  values (v_uid, p_project_id, 1, 0, v_acct_best, now(), now())
  on conflict (user_id, project_id)
  do update set
    best_score     = greatest(coalesce(public.user_game_history.best_score, excluded.best_score), excluded.best_score),
    last_played_at = now();

  -- Save the user's highest score to the game leaderboard when leaderboards are enabled.
  if v_lb_enabled then
    if v_prev_lb is null or p_score > v_prev_lb then
      v_lb_improved := true;
      v_lb_best := p_score;
      insert into public.project_scores (project_id, user_id, score, updated_at)
      values (p_project_id, v_uid, v_lb_best, now())
      on conflict (project_id, user_id)
      do update set score = excluded.score, updated_at = now()
      where excluded.score > public.project_scores.score;
    else
      v_lb_best := v_prev_lb;
    end if;

    select count(*) + 1 into v_rank
    from public.project_scores s
    where s.project_id = p_project_id and s.score > v_lb_best;
  end if;

  return query select v_acct_best, v_lb_best, v_rank, v_acct_improved, v_lb_improved, v_lb_enabled;
end;
$$;

revoke all on function public.submit_project_score(uuid, numeric) from public;
grant execute on function public.submit_project_score(uuid, numeric) to authenticated;

-- ---------- Respect leaderboard_enabled in Public Leaderboard ----------
drop function if exists public.get_project_leaderboard(uuid, integer);

create or replace function public.get_project_leaderboard(
  p_project_id uuid,
  p_limit      integer default 20
)
returns table (
  rank         bigint,
  user_id      text,
  handle       text,
  avatar_color text,
  score        numeric,
  updated_at   timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    row_number() over (order by s.score desc, s.updated_at asc) as rank,
    s.user_id,
    pr.handle,
    pr.avatar_color,
    s.score,
    s.updated_at
  from public.project_scores s
  join public.projects p on p.id = s.project_id
  join public.profiles pr on pr.id = s.user_id
  where s.project_id = p_project_id
    and p.leaderboard_enabled = true
    and (p.status = 'published' or (select auth.uid()) = p.owner_id)
  order by s.score desc, s.updated_at asc
  limit least(greatest(coalesce(p_limit, 20), 1), 50);
$$;

revoke all on function public.get_project_leaderboard(uuid, integer) from public;
grant execute on function public.get_project_leaderboard(uuid, integer) to anon, authenticated;

-- ---------- User Games Played History ----------
drop function if exists public.get_user_play_history(text, integer);

create or replace function public.get_user_play_history(
  p_profile_id text,
  p_limit      integer default 50
)
returns table (
  project_id         uuid,
  slug               text,
  name               text,
  dimension          text,
  thumbnail          text,
  creator_handle     text,
  creator_color      text,
  play_count         integer,
  total_play_seconds integer,
  best_score         numeric,
  last_played_at     timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    p.id as project_id,
    p.slug,
    p.name,
    p.dimension,
    p.thumbnail,
    cr.handle as creator_handle,
    cr.avatar_color as creator_color,
    h.play_count,
    h.total_play_seconds,
    h.best_score,
    h.last_played_at
  from public.user_game_history h
  join public.profiles owner_pr on owner_pr.id = h.user_id
  join public.projects p on p.id = h.project_id
  join public.profiles cr on cr.id = p.owner_id
  where h.user_id = p_profile_id
    and (owner_pr.history_public = true or (select auth.uid()) = p_profile_id)
    and (p.status = 'published' or (select auth.uid()) = p.owner_id)
  order by h.last_played_at desc
  limit least(greatest(coalesce(p_limit, 50), 1), 100);
$$;

revoke all on function public.get_user_play_history(text, integer) from public;
grant execute on function public.get_user_play_history(text, integer) to anon, authenticated;

-- ---------- Updated Profile Channel Summary (includes history_public) ----------
drop function if exists public.get_channel_summary(text);

create or replace function public.get_channel_summary(p_handle text)
returns table (
  id              text,
  handle          text,
  avatar_color    text,
  history_public  boolean,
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
    p.history_public,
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

-- ---------- Updated Playable Game RPC (includes leaderboard_enabled + user_best_score) ----------
drop function if exists public.get_playable_game(text);

create or replace function public.get_playable_game(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid        text := (select auth.uid());
  v_row        record;
  v_scenes     jsonb;
  v_assets     jsonb;
  v_following  boolean := false;
  v_liked      boolean := false;
  v_best_score numeric := null;
  v_remix_src  jsonb := null;
begin
  select
    p.id, p.slug, p.name, p.dimension, p.status, p.thumbnail,
    p.leaderboard_enabled,
    p.play_count, p.like_count, p.comment_count, p.remix_count, p.remixed_from_id,
    p.published_at, p.updated_at, p.owner_id,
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

  if v_uid is not null then
    select exists (
      select 1 from public.project_likes l where l.project_id = v_row.id and l.user_id = v_uid
    ) into v_liked;
    select greatest(
      (select h.best_score from public.user_game_history h where h.user_id = v_uid and h.project_id = v_row.id),
      (select s.score from public.project_scores s where s.user_id = v_uid and s.project_id = v_row.id)
    ) into v_best_score;
    if v_uid <> v_row.owner_id then
      select exists (
        select 1 from public.follows f where f.follower_id = v_uid and f.following_id = v_row.owner_id
      ) into v_following;
    end if;
  end if;

  if v_row.remixed_from_id is not null then
    select jsonb_build_object('slug', src.slug, 'name', src.name, 'creator_handle', spr.handle)
    into v_remix_src
    from public.projects src
    join public.profiles spr on spr.id = src.owner_id
    where src.id = v_row.remixed_from_id and src.status = 'published'
    limit 1;
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'slug', v_row.slug,
    'name', v_row.name,
    'dimension', v_row.dimension,
    'status', v_row.status,
    'thumbnail', v_row.thumbnail,
    'leaderboard_enabled', v_row.leaderboard_enabled,
    'play_count', v_row.play_count,
    'like_count', v_row.like_count,
    'comment_count', v_row.comment_count,
    'remix_count', v_row.remix_count,
    'is_liked', v_liked,
    'user_best_score', v_best_score,
    'remixed_from', v_remix_src,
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

-- ---------- Updated Analytics RPC (includes user games_played & total_play_seconds) ----------
drop function if exists public.get_creator_analytics(integer);

create or replace function public.get_creator_analytics(p_days integer default 14)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid    text := (select auth.uid());
  v_days   integer := least(greatest(coalesce(p_days, 14), 7), 30);
  v_totals jsonb;
  v_player jsonb;
  v_daily  jsonb;
  v_games  jsonb;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'plays', coalesce(sum(p.play_count), 0),
    'likes', coalesce(sum(p.like_count), 0),
    'comments', coalesce(sum(p.comment_count), 0),
    'remixes', coalesce(sum(p.remix_count), 0),
    'games', count(*) filter (where p.status = 'published')
  ) into v_totals
  from public.projects p
  where p.owner_id = v_uid;

  select jsonb_build_object(
    'games_played', count(*)::int,
    'total_sessions', coalesce(sum(h.play_count), 0)::int,
    'total_play_seconds', coalesce(sum(h.total_play_seconds), 0)::bigint
  ) into v_player
  from public.user_game_history h
  where h.user_id = v_uid;

  with days as (
    select generate_series(
      ((now() at time zone 'utc')::date - (v_days - 1)),
      (now() at time zone 'utc')::date,
      interval '1 day'
    )::date as d
  ),
  agg as (
    select
      ds.day,
      sum(ds.plays)::int as plays,
      sum(ds.likes)::int as likes,
      sum(ds.comments)::int as comments,
      sum(ds.remixes)::int as remixes
    from public.project_daily_stats ds
    join public.projects p on p.id = ds.project_id
    where p.owner_id = v_uid
      and ds.day >= ((now() at time zone 'utc')::date - (v_days - 1))
    group by ds.day
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'day', to_char(days.d, 'YYYY-MM-DD'),
      'plays', coalesce(agg.plays, 0),
      'likes', coalesce(agg.likes, 0),
      'comments', coalesce(agg.comments, 0),
      'remixes', coalesce(agg.remixes, 0)
    ) order by days.d asc
  ), '[]'::jsonb) into v_daily
  from days
  left join agg on agg.day = days.d;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', p.id,
      'slug', p.slug,
      'name', p.name,
      'dimension', p.dimension,
      'status', p.status,
      'thumbnail', p.thumbnail,
      'leaderboard_enabled', p.leaderboard_enabled,
      'play_count', p.play_count,
      'like_count', p.like_count,
      'comment_count', p.comment_count,
      'remix_count', p.remix_count,
      'score_count', (select count(*)::int from public.project_scores s where s.project_id = p.id)
    ) order by p.play_count desc, p.like_count desc, p.updated_at desc
  ), '[]'::jsonb) into v_games
  from public.projects p
  where p.owner_id = v_uid;

  return jsonb_build_object(
    'totals', coalesce(v_totals, '{}'::jsonb),
    'player', coalesce(v_player, '{"games_played":0,"total_sessions":0,"total_play_seconds":0}'::jsonb),
    'daily', v_daily,
    'games', v_games
  );
end;
$$;

revoke all on function public.get_creator_analytics(integer) from public;
grant execute on function public.get_creator_analytics(integer) to authenticated;
