-- Additive migration for strict daily play counting, likes, comments, remixes,
-- per-game leaderboards, and creator analytics. Zero edits to applied migrations.

alter table public.projects
  add column if not exists play_count      integer not null default 0 check (play_count >= 0),
  add column if not exists like_count      integer not null default 0 check (like_count >= 0),
  add column if not exists comment_count   integer not null default 0 check (comment_count >= 0),
  add column if not exists remix_count     integer not null default 0 check (remix_count >= 0),
  add column if not exists remixed_from_id uuid references public.projects(id) on delete set null;

create index if not exists projects_remixed_from_idx
  on public.projects (remixed_from_id)
  where (remixed_from_id is not null);

-- 1. Strict deduplicated daily play records (server-only via adminDb).
create table if not exists public.project_plays (
  project_id uuid not null references public.projects(id) on delete cascade,
  viewer_key text not null check (char_length(viewer_key) between 8 and 128),
  play_day   date not null default (now() at time zone 'utc')::date,
  created_at timestamptz not null default now(),
  primary key (project_id, viewer_key, play_day)
);

alter table public.project_plays enable row level security;
revoke all on table public.project_plays from public, anon, authenticated;

-- 2. Likes (one per user per game; toggled atomically via RPC).
create table if not exists public.project_likes (
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id    text not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

create index if not exists project_likes_user_idx on public.project_likes (user_id, created_at desc);

alter table public.project_likes enable row level security;
revoke all on table public.project_likes from public, anon, authenticated;

-- 3. Comments (1-500 chars; author or game owner may delete).
create table if not exists public.project_comments (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  author_id  text not null references public.profiles(id) on delete cascade,
  body       text not null check (char_length(trim(body)) between 1 and 500 and char_length(body) <= 500),
  created_at timestamptz not null default now()
);

create index if not exists project_comments_project_idx
  on public.project_comments (project_id, created_at desc);
create index if not exists project_comments_author_idx
  on public.project_comments (author_id, created_at desc);

alter table public.project_comments enable row level security;
revoke all on table public.project_comments from public, anon, authenticated;

-- 4. Per-game high-score leaderboards (one personal best per user per game).
create table if not exists public.project_scores (
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id    text not null references public.profiles(id) on delete cascade,
  score      numeric not null check (score >= -1000000000000 and score <= 1000000000000),
  updated_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

create index if not exists project_scores_rank_idx
  on public.project_scores (project_id, score desc, updated_at asc);

alter table public.project_scores enable row level security;
revoke all on table public.project_scores from public, anon, authenticated;

-- 5. Daily analytics buckets per game (UTC day).
create table if not exists public.project_daily_stats (
  project_id uuid not null references public.projects(id) on delete cascade,
  day        date not null default (now() at time zone 'utc')::date,
  plays      integer not null default 0 check (plays >= 0),
  likes      integer not null default 0 check (likes >= 0),
  comments   integer not null default 0 check (comments >= 0),
  remixes    integer not null default 0 check (remixes >= 0),
  primary key (project_id, day)
);

create index if not exists project_daily_stats_day_idx
  on public.project_daily_stats (day desc, project_id);

alter table public.project_daily_stats enable row level security;
revoke all on table public.project_daily_stats from public, anon, authenticated;

-- ---------- Strict Server-Only Play Recording ----------
drop function if exists public.record_project_play(text, text);

create or replace function public.record_project_play(
  p_slug       text,
  p_viewer_key text
)
returns table (
  counted    boolean,
  play_count integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_proj_id  uuid;
  v_count    integer;
  v_today    date := (now() at time zone 'utc')::date;
  v_inserted integer := 0;
begin
  if p_viewer_key is null or char_length(trim(p_viewer_key)) < 8 then
    return;
  end if;

  select p.id, p.play_count into v_proj_id, v_count
  from public.projects p
  where p.slug = lower(trim(coalesce(p_slug, '')))
    and p.status = 'published'
  limit 1;

  if v_proj_id is null then
    return;
  end if;

  insert into public.project_plays (project_id, viewer_key, play_day)
  values (v_proj_id, trim(p_viewer_key), v_today)
  on conflict (project_id, viewer_key, play_day) do nothing;

  get diagnostics v_inserted = row_count;

  if v_inserted > 0 then
    update public.projects p
    set play_count = p.play_count + 1
    where p.id = v_proj_id
    returning p.play_count into v_count;

    insert into public.project_daily_stats (project_id, day, plays)
    values (v_proj_id, v_today, 1)
    on conflict (project_id, day)
    do update set plays = public.project_daily_stats.plays + 1;
  end if;

  return query select (v_inserted > 0), coalesce(v_count, 0);
end;
$$;

-- Strictly server-side (service_role only) so browser clients cannot spoof viewer_key.
revoke all on function public.record_project_play(text, text) from public, anon, authenticated;

-- ---------- Likes ----------
drop function if exists public.toggle_project_like(uuid);

create or replace function public.toggle_project_like(p_project_id uuid)
returns table (
  liked      boolean,
  like_count integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     text := (select auth.uid());
  v_today   date := (now() at time zone 'utc')::date;
  v_deleted integer := 0;
  v_count   integer := 0;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid) then
    raise exception 'PROFILE_REQUIRED' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.projects p
    where p.id = p_project_id and (p.status = 'published' or p.owner_id = v_uid)
  ) then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  delete from public.project_likes
  where project_id = p_project_id and user_id = v_uid;
  get diagnostics v_deleted = row_count;

  if v_deleted > 0 then
    update public.projects p
    set like_count = greatest(0, p.like_count - 1)
    where p.id = p_project_id
    returning p.like_count into v_count;
    return query select false, coalesce(v_count, 0);
  else
    insert into public.project_likes (project_id, user_id)
    values (p_project_id, v_uid)
    on conflict (project_id, user_id) do nothing;

    update public.projects p
    set like_count = (select count(*)::int from public.project_likes l where l.project_id = p_project_id)
    where p.id = p_project_id
    returning p.like_count into v_count;

    insert into public.project_daily_stats (project_id, day, likes)
    values (p_project_id, v_today, 1)
    on conflict (project_id, day)
    do update set likes = public.project_daily_stats.likes + 1;

    return query select true, coalesce(v_count, 0);
  end if;
end;
$$;

revoke all on function public.toggle_project_like(uuid) from public;
grant execute on function public.toggle_project_like(uuid) to authenticated;

-- ---------- Comments ----------
drop function if exists public.get_project_comments(uuid, integer, integer);

create or replace function public.get_project_comments(
  p_project_id uuid,
  p_limit      integer default 40,
  p_offset     integer default 0
)
returns table (
  id            uuid,
  body          text,
  created_at    timestamptz,
  author_id     text,
  author_handle text,
  author_color  text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    c.id,
    c.body,
    c.created_at,
    c.author_id,
    pr.handle as author_handle,
    pr.avatar_color as author_color
  from public.project_comments c
  join public.projects p on p.id = c.project_id
  join public.profiles pr on pr.id = c.author_id
  where c.project_id = p_project_id
    and (p.status = 'published' or (select auth.uid()) = p.owner_id)
  order by c.created_at desc, c.id desc
  limit least(greatest(coalesce(p_limit, 40), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.get_project_comments(uuid, integer, integer) from public;
grant execute on function public.get_project_comments(uuid, integer, integer) to anon, authenticated;

drop function if exists public.add_project_comment(uuid, text);

create or replace function public.add_project_comment(
  p_project_id uuid,
  p_body       text
)
returns table (
  id            uuid,
  body          text,
  created_at    timestamptz,
  author_id     text,
  author_handle text,
  author_color  text,
  comment_count integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    text := (select auth.uid());
  v_clean  text := trim(coalesce(p_body, ''));
  v_today  date := (now() at time zone 'utc')::date;
  v_handle text;
  v_color  text;
  v_cid    uuid;
  v_cat    timestamptz;
  v_count  integer := 0;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  select pr.handle, pr.avatar_color into v_handle, v_color
  from public.profiles pr where pr.id = v_uid;
  if v_handle is null then
    raise exception 'PROFILE_REQUIRED' using errcode = '42501';
  end if;
  if char_length(v_clean) < 1 or char_length(v_clean) > 500 then
    raise exception 'INVALID_COMMENT' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.projects p
    where p.id = p_project_id and (p.status = 'published' or p.owner_id = v_uid)
  ) then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Simple anti-spam cooldown (3s per user)
  if exists (
    select 1 from public.project_comments c
    where c.author_id = v_uid and c.created_at > now() - interval '3 seconds'
  ) then
    raise exception 'RATE_LIMITED' using errcode = '42901';
  end if;

  insert into public.project_comments (project_id, author_id, body)
  values (p_project_id, v_uid, v_clean)
  returning public.project_comments.id, public.project_comments.created_at into v_cid, v_cat;

  update public.projects p
  set comment_count = (select count(*)::int from public.project_comments c where c.project_id = p_project_id)
  where p.id = p_project_id
  returning p.comment_count into v_count;

  insert into public.project_daily_stats (project_id, day, comments)
  values (p_project_id, v_today, 1)
  on conflict (project_id, day)
  do update set comments = public.project_daily_stats.comments + 1;

  return query select v_cid, v_clean, v_cat, v_uid, v_handle, coalesce(v_color, ''), coalesce(v_count, 0);
end;
$$;

revoke all on function public.add_project_comment(uuid, text) from public;
grant execute on function public.add_project_comment(uuid, text) to authenticated;

drop function if exists public.delete_project_comment(uuid);

create or replace function public.delete_project_comment(p_comment_id uuid)
returns table (
  deleted       boolean,
  comment_count integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     text := (select auth.uid());
  v_proj_id uuid;
  v_author  text;
  v_owner   text;
  v_count   integer := 0;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;

  select c.project_id, c.author_id, p.owner_id
  into v_proj_id, v_author, v_owner
  from public.project_comments c
  join public.projects p on p.id = c.project_id
  where c.id = p_comment_id;

  if v_proj_id is null then
    return query select false, 0;
    return;
  end if;
  if v_uid <> v_author and v_uid <> v_owner then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  delete from public.project_comments where id = p_comment_id;

  update public.projects p
  set comment_count = (select count(*)::int from public.project_comments c where c.project_id = v_proj_id)
  where p.id = v_proj_id
  returning p.comment_count into v_count;

  return query select true, coalesce(v_count, 0);
end;
$$;

revoke all on function public.delete_project_comment(uuid) from public;
grant execute on function public.delete_project_comment(uuid) to authenticated;

-- ---------- Remixes ----------
drop function if exists public.remix_project(text);

create or replace function public.remix_project(p_source_slug text)
returns table (
  id        uuid,
  slug      text,
  name      text,
  dimension text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    text := (select auth.uid());
  v_src    record;
  v_count  integer := 0;
  v_today  date := (now() at time zone 'utc')::date;
  v_name   text;
  v_new    record;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles pr where pr.id = v_uid) then
    raise exception 'PROFILE_REQUIRED' using errcode = '42501';
  end if;

  select p.id, p.name, p.dimension, p.thumbnail, p.owner_id, p.status
  into v_src
  from public.projects p
  where p.slug = lower(trim(coalesce(p_source_slug, '')))
    and (p.status = 'published' or p.owner_id = v_uid)
  limit 1;

  if v_src.id is null then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select count(*)::int into v_count from public.projects p where p.owner_id = v_uid;
  if v_count >= 50 then
    raise exception 'PROJECT_LIMIT_REACHED' using errcode = '22023';
  end if;

  v_name := trim(left(v_src.name, 52)) || ' (Remix)';

  insert into public.projects (owner_id, name, dimension, status, thumbnail, remixed_from_id)
  values (v_uid, v_name, v_src.dimension, 'draft', coalesce(v_src.thumbnail, ''), v_src.id)
  returning public.projects.id, public.projects.slug, public.projects.name, public.projects.dimension
  into v_new;

  insert into public.project_scenes (project_id, owner_id, name, sort_order, is_entry, code, config)
  select v_new.id, v_uid, s.name, s.sort_order, s.is_entry, s.code, s.config
  from public.project_scenes s
  where s.project_id = v_src.id;

  insert into public.project_assets (project_id, owner_id, name, kind, content)
  select v_new.id, v_uid, a.name, a.kind, a.content
  from public.project_assets a
  where a.project_id = v_src.id;

  update public.projects p
  set remix_count = p.remix_count + 1
  where p.id = v_src.id;

  insert into public.project_daily_stats (project_id, day, remixes)
  values (v_src.id, v_today, 1)
  on conflict (project_id, day)
  do update set remixes = public.project_daily_stats.remixes + 1;

  return query select v_new.id, v_new.slug, v_new.name, v_new.dimension;
end;
$$;

revoke all on function public.remix_project(text) from public;
grant execute on function public.remix_project(text) to authenticated;

-- ---------- Leaderboards ----------
drop function if exists public.submit_project_score(uuid, numeric);

create or replace function public.submit_project_score(
  p_project_id uuid,
  p_score      numeric
)
returns table (
  score    numeric,
  rank     bigint,
  improved boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      text := (select auth.uid());
  v_prev     numeric;
  v_best     numeric;
  v_improved boolean := false;
  v_rank     bigint := 1;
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
  if not exists (
    select 1 from public.projects p
    where p.id = p_project_id and (p.status = 'published' or p.owner_id = v_uid)
  ) then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select s.score into v_prev
  from public.project_scores s
  where s.project_id = p_project_id and s.user_id = v_uid;

  if v_prev is null or p_score > v_prev then
    v_improved := true;
    insert into public.project_scores (project_id, user_id, score, updated_at)
    values (p_project_id, v_uid, p_score, now())
    on conflict (project_id, user_id)
    do update set score = excluded.score, updated_at = now()
    where excluded.score > public.project_scores.score;
    v_best := p_score;
  else
    v_best := v_prev;
  end if;

  select count(*) + 1 into v_rank
  from public.project_scores s
  where s.project_id = p_project_id and s.score > v_best;

  return query select v_best, v_rank, v_improved;
end;
$$;

revoke all on function public.submit_project_score(uuid, numeric) from public;
grant execute on function public.submit_project_score(uuid, numeric) to authenticated;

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
    and (p.status = 'published' or (select auth.uid()) = p.owner_id)
  order by s.score desc, s.updated_at asc
  limit least(greatest(coalesce(p_limit, 20), 1), 50);
$$;

revoke all on function public.get_project_leaderboard(uuid, integer) from public;
grant execute on function public.get_project_leaderboard(uuid, integer) to anon, authenticated;

drop function if exists public.reset_project_leaderboard(uuid);

create or replace function public.reset_project_leaderboard(p_project_id uuid)
returns boolean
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
  if not exists (
    select 1 from public.projects p where p.id = p_project_id and p.owner_id = v_uid
  ) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  delete from public.project_scores where project_id = p_project_id;
  return true;
end;
$$;

revoke all on function public.reset_project_leaderboard(uuid) from public;
grant execute on function public.reset_project_leaderboard(uuid) to authenticated;

-- ---------- Creator Analytics (Owner-Only) ----------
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
    'daily', v_daily,
    'games', v_games
  );
end;
$$;

revoke all on function public.get_creator_analytics(integer) from public;
grant execute on function public.get_creator_analytics(integer) to authenticated;

-- ---------- Updated Catalog & Playable Game RPCs (include real counts, like state, remix source) ----------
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
  play_count     integer,
  like_count     integer,
  remix_count    integer,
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
    p.play_count,
    p.like_count,
    p.remix_count,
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
  v_uid       text := (select auth.uid());
  v_row       record;
  v_scenes    jsonb;
  v_assets    jsonb;
  v_following boolean := false;
  v_liked     boolean := false;
  v_remix_src jsonb := null;
begin
  select
    p.id, p.slug, p.name, p.dimension, p.status, p.thumbnail,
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
    'play_count', v_row.play_count,
    'like_count', v_row.like_count,
    'comment_count', v_row.comment_count,
    'remix_count', v_row.remix_count,
    'is_liked', v_liked,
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
