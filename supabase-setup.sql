-- Room Selections — database setup for Step 1 (job setup and plans).
-- Project: "BeyondSteveo's Project". Safe to run more than once.
-- Creates only new things named selections_*. Does not change Job Book or Field Measure.

------------------------------------------------------------------------------
-- 1. Jobs: one per Job Book job that has selections.
------------------------------------------------------------------------------
create table if not exists public.selections_jobs (
  id             uuid primary key default gen_random_uuid(),
  team_id        uuid not null default teams_private.current_team(),
  jobbook_job_id text not null,          -- jobbook_jobs.id (a soft link; Job Book is never changed)
  project_name   text not null,          -- copied from the Job Book job name, editable here
  client_name    text not null default '',
  address        text not null default '',
  client_token   text not null unique    -- the private code in the client link (64 hex characters)
                   default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  archived       boolean not null default false,
  created_at     timestamptz not null default now(),
  created_by     uuid default auth.uid(),
  updated_at     timestamptz not null default now(),
  unique (team_id, jobbook_job_id)
);

------------------------------------------------------------------------------
-- 2. Plans: a whole floor (SketchUp image or Field Measure interior) or one scanned room (Lagarsoft).
------------------------------------------------------------------------------
create table if not exists public.selections_plans (
  id            uuid primary key default gen_random_uuid(),
  job_id        uuid not null references public.selections_jobs(id) on delete cascade,
  team_id       uuid not null default teams_private.current_team(),
  name          text not null,
  kind          text not null check (kind in ('scan', 'image', 'fieldmeasure')),
  file_path     text,                    -- original file in the private selections-originals bucket
  file_name     text,
  geometry      jsonb not null default '{}'::jsonb,  -- scan: shapes in metres; image: {w, h}; fieldmeasure: rooms in inches
  rotation_deg  double precision not null default 0, -- straightening angle, display only
  display_image text check (display_image is null or length(display_image) < 8000000), -- phone-size JPEG for image plans
  sort          integer not null default 0,
  created_at    timestamptz not null default now(),
  created_by    uuid default auth.uid()
);
create index if not exists selections_plans_job_idx on public.selections_plans (job_id);

-- Keep updated_at current on jobs.
create or replace function public.selections_touch() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists selections_jobs_touch on public.selections_jobs;
create trigger selections_jobs_touch before update on public.selections_jobs
  for each row execute function public.selections_touch();

------------------------------------------------------------------------------
-- 3. Access: signed-in team members only. Clients never read these tables.
------------------------------------------------------------------------------
alter table public.selections_jobs  enable row level security;
alter table public.selections_plans enable row level security;
revoke all on public.selections_jobs, public.selections_plans from anon;

drop policy if exists "team read"   on public.selections_jobs;
drop policy if exists "team add"    on public.selections_jobs;
drop policy if exists "team change" on public.selections_jobs;
drop policy if exists "team remove" on public.selections_jobs;
create policy "team read"   on public.selections_jobs for select to authenticated
  using ((select teams_private.in_team(team_id)));
create policy "team add"    on public.selections_jobs for insert to authenticated
  with check ((select teams_private.in_team(team_id)));
create policy "team change" on public.selections_jobs for update to authenticated
  using ((select teams_private.in_team(team_id))) with check ((select teams_private.in_team(team_id)));
create policy "team remove" on public.selections_jobs for delete to authenticated
  using ((select teams_private.in_team(team_id)));

drop policy if exists "team read"   on public.selections_plans;
drop policy if exists "team add"    on public.selections_plans;
drop policy if exists "team change" on public.selections_plans;
drop policy if exists "team remove" on public.selections_plans;
create policy "team read"   on public.selections_plans for select to authenticated
  using ((select teams_private.in_team(team_id)));
create policy "team add"    on public.selections_plans for insert to authenticated
  with check ((select teams_private.in_team(team_id)) and exists (
    select 1 from public.selections_jobs j where j.id = job_id and j.team_id = selections_plans.team_id));
create policy "team change" on public.selections_plans for update to authenticated
  using ((select teams_private.in_team(team_id))) with check ((select teams_private.in_team(team_id)));
create policy "team remove" on public.selections_plans for delete to authenticated
  using ((select teams_private.in_team(team_id)));

------------------------------------------------------------------------------
-- 4. Client link: the only door clients have. Takes the code from the link and
--    returns that one job's name and plans. No address, no prices, no other jobs.
------------------------------------------------------------------------------
create or replace function public.selections_client_job(p_token text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'project_name', j.project_name,
    'client_name',  j.client_name,
    'plans', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'name', p.name, 'kind', p.kind, 'geometry', p.geometry,
               'rotation_deg', p.rotation_deg, 'display_image', p.display_image)
             order by p.sort, p.created_at)
      from public.selections_plans p where p.job_id = j.id), '[]'::jsonb))
  from public.selections_jobs j
  where length(p_token) >= 32 and j.client_token = p_token and not j.archived;
$$;
revoke all on function public.selections_client_job(text) from public;
grant execute on function public.selections_client_job(text) to anon, authenticated;

------------------------------------------------------------------------------
-- 5. Private storage for original imported files (Lagarsoft zips, plan images).
--    Path: <team_id>/<job_id>/<plan_id>/<file name>. Team members only.
------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values ('selections-originals', 'selections-originals', false, 52428800)
on conflict (id) do nothing;

drop policy if exists "selections originals: team read"   on storage.objects;
drop policy if exists "selections originals: team add"    on storage.objects;
drop policy if exists "selections originals: team remove" on storage.objects;
create policy "selections originals: team read" on storage.objects for select to authenticated
  using (bucket_id = 'selections-originals' and case
    when (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    then teams_private.in_team(((storage.foldername(name))[1])::uuid) else false end);
create policy "selections originals: team add" on storage.objects for insert to authenticated
  with check (bucket_id = 'selections-originals' and case
    when (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    then teams_private.in_team(((storage.foldername(name))[1])::uuid) else false end);
create policy "selections originals: team remove" on storage.objects for delete to authenticated
  using (bucket_id = 'selections-originals' and case
    when (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    then teams_private.in_team(((storage.foldername(name))[1])::uuid) else false end);
