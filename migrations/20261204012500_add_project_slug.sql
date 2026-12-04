-- Add short 10-char URL slug to Studio projects (e.g. /studio/h4hsdksjak).

alter table public.projects
  add column slug text;

update public.projects
  set slug = lower(substr(md5(id::text || created_at::text), 1, 10))
  where slug is null;

alter table public.projects
  alter column slug set default lower(substr(md5(gen_random_uuid()::text), 1, 10)),
  alter column slug set not null;

create unique index projects_slug_uidx on public.projects (slug);
