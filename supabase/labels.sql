-- ============================================================================
-- Fyby Label Accounts (Phase 1)
--
-- A label (record label / management company) has members (the people who
-- run it) and a roster of artists. Members can upload songs to roster
-- artists' pages, release each song under one of their labels
-- (tracks.label_id), and take a default label share of each roster artist's
-- payout (paid as an automatic contributor split on songs the label uploads).
-- AI artists are label-created artist pages flagged artists.is_ai.
--
-- All writes go through server actions (app/actions/labels.ts,
-- app/actions/upload.ts) with the service-role client after a permission
-- check, so these tables only get read policies here.
-- ============================================================================

create table if not exists public.labels (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner_user_id uuid not null references public.profiles(id) on delete cascade,
  stripe_account_id text,
  created_at timestamptz not null default now()
);

create table if not exists public.label_members (
  label_id uuid not null references public.labels(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'owner' check (role in ('owner', 'manager')),
  created_at timestamptz not null default now(),
  primary key (label_id, user_id)
);

create table if not exists public.label_artists (
  label_id uuid not null references public.labels(id) on delete cascade,
  artist_id uuid not null references public.artists(id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'invited', 'removed')),
  label_share_percent numeric not null default 0
    check (label_share_percent >= 0 and label_share_percent <= 100),
  created_at timestamptz not null default now(),
  primary key (label_id, artist_id)
);

alter table public.artists add column if not exists is_ai boolean not null default false;
alter table public.tracks add column if not exists label_id uuid references public.labels(id) on delete set null;
-- tracks uses per-column SELECT grants (security_hide_track_columns.sql).
grant select (label_id) on public.tracks to anon, authenticated;

alter table public.labels enable row level security;
alter table public.label_members enable row level security;
alter table public.label_artists enable row level security;

drop policy if exists "labels are publicly readable" on public.labels;
create policy "labels are publicly readable" on public.labels for select using (true);

drop policy if exists "members read their own memberships" on public.label_members;
create policy "members read their own memberships" on public.label_members
  for select using (user_id = auth.uid());

-- Artist ids the signed-in user can manage through an active label roster.
-- security definer so storage policies can call it without RLS recursion.
create or replace function public.label_managed_artist_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select la.artist_id
  from public.label_artists la
  join public.label_members lm on lm.label_id = la.label_id
  where lm.user_id = auth.uid() and la.status = 'active'
$$;

drop policy if exists "label members and artists read rosters" on public.label_artists;
create policy "label members and artists read rosters" on public.label_artists
  for select using (
    label_id in (select label_id from public.label_members where user_id = auth.uid())
    or artist_id in (select id from public.artists where user_id = auth.uid())
  );

-- Storage: label members may upload into roster artists' folders, the same
-- <artist_id>/... path convention the artist's own policies use. Policies are
-- OR'd, so the artists' own policies are unchanged.
drop policy if exists "label members upload roster audio" on storage.objects;
create policy "label members upload roster audio" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'track-audio'
    and (storage.foldername(name))[1] in (select a::text from public.label_managed_artist_ids() a)
  );

drop policy if exists "label members read roster audio" on storage.objects;
create policy "label members read roster audio" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'track-audio'
    and (storage.foldername(name))[1] in (select a::text from public.label_managed_artist_ids() a)
  );

drop policy if exists "label members upload roster covers" on storage.objects;
create policy "label members upload roster covers" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'track-covers'
    and (storage.foldername(name))[1] in (select a::text from public.label_managed_artist_ids() a)
  );

drop policy if exists "label members upload roster previews" on storage.objects;
create policy "label members upload roster previews" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'track-previews'
    and (storage.foldername(name))[1] in (select a::text from public.label_managed_artist_ids() a)
  );
