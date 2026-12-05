-- Additive migration: record user acceptance of Terms of Service and Privacy Policy versions
-- with explicit 13+ age confirmation. Server-side writes via service_role; users can read own records.

create table if not exists public.legal_acceptances (
  user_id       text not null references auth."user"(id) on delete cascade,
  doc_version   text not null check (doc_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  age_confirmed boolean not null default true check (age_confirmed = true),
  accepted_at   timestamptz not null default now(),
  primary key (user_id, doc_version)
);

create index if not exists legal_acceptances_accepted_at_idx
  on public.legal_acceptances (accepted_at desc);

alter table public.legal_acceptances enable row level security;

revoke all on table public.legal_acceptances from public, anon, authenticated;
grant select on table public.legal_acceptances to authenticated;

drop policy if exists "legal_acceptances_select_own" on public.legal_acceptances;
create policy "legal_acceptances_select_own" on public.legal_acceptances
  for select to authenticated
  using ((select auth.uid()) = user_id);
