-- Remove old static word-list moderation functions/triggers,
-- add a minimal AI moderation cache table, lock profile creation to server-side
-- AI verification, and expose whoami() for server-side JWT verification.

drop trigger if exists trg_profiles_enforce_handle on public.profiles;
drop function if exists public.enforce_profile_handle();
drop function if exists public.check_handle(text);
drop function if exists public.is_handle_blocked(text);
drop function if exists public.normalize_handle_leet(text);

-- Lock profile handle creation/changes to server-side service_role (after AI review).
drop policy if exists "profiles_insert_own" on public.profiles;
drop policy if exists "profiles_update_own" on public.profiles;
revoke insert, update on public.profiles from authenticated;

-- Cache AI moderation verdicts so each unique handle is reviewed once.
-- No grants to anon/authenticated: accessed strictly by server code (service_role).
create table public.handle_reviews (
  handle     text primary key,
  allowed    boolean not null,
  checked_at timestamptz not null default now()
);

alter table public.handle_reviews enable row level security;

-- Cryptographic JWT identity helper for server routes calling the Data API with a user's JWT.
create or replace function public.whoami()
returns text
language sql
stable
set search_path = public
as $$
  select auth.uid();
$$;

revoke all on function public.whoami() from public;
grant execute on function public.whoami() to authenticated;
