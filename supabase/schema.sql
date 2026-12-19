-- Fyby schema
--
-- Safe to re-run: every statement is idempotent (create-if-not-exists /
-- add-column-if-not-exists / drop-then-create for policies), so this same
-- file works both for a brand-new Supabase project and for picking up
-- changes on the existing live project.
--
-- Run in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.

-- ============================================================================
-- 1. profiles: one row per authenticated user, extends auth.users
-- ============================================================================
create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('artist', 'fan')),
  display_name text not null,
  created_at timestamptz not null default now()
);

-- ============================================================================
-- 2. artists: one row per artist account (role = 'artist' in profiles)
-- ============================================================================
create table if not exists artists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references profiles(id) on delete cascade,
  bio text,
  created_at timestamptz not null default now()
);

-- Stripe Connect account id for payouts (added in the Stripe Connect phase).
alter table artists add column if not exists stripe_account_id text;

-- Lets an artist "cancel"/pause their page without deleting anything: the
-- account, bio, tracks, sales history, and payout setup all stay exactly as
-- they are — only public visibility toggles off. Defaults true so every
-- existing artist stays visible with no backfill needed. See
-- app/actions/artist.ts (setArtistActive) for the toggle, and
-- app/dashboard/ArtistVisibilityManager.tsx for the dashboard control.
alter table artists add column if not exists is_active boolean not null default true;

-- ============================================================================
-- 3. tracks
-- ============================================================================
create table if not exists tracks (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid not null references artists(id) on delete cascade,
  title text not null,
  price_cents integer not null check (price_cents >= 0),
  created_at timestamptz not null default now()
);

-- Optional lyrics an artist can add at upload time, shown alongside the
-- per-track contributor credits (contributors.name, filtered by track_id)
-- in a lyrics/credits dialog on the track (app/artists/[id]/page.tsx) --
-- same idea as Apple Music's lyrics+credits sheet, just names, no
-- percentages, since the split itself is private business between the
-- artist and their contributors.
alter table tracks add column if not exists lyrics text;

-- cover_url: full public URL in the public "track-covers" bucket — fine to
-- expose directly, it's artwork, not the paid content.
alter table tracks add column if not exists cover_url text;

-- audio_path: a *storage path* (not a URL) inside the private "track-audio"
-- bucket, e.g. "<artist_id>/171234-song.mp3". Deliberately not a public URL —
-- the whole point is that nobody can stream/download the paid track without
-- a signed URL minted after a verified purchase. See app/success/page.tsx
-- and app/dashboard/page.tsx for where signed URLs get generated.
alter table tracks add column if not exists audio_path text;

-- Legacy column from before audio was made private. Some early rows may
-- still have a direct (public) audio_url here instead of audio_path — the
-- app falls back to it when audio_path is null. Do not use this for new
-- uploads.
alter table tracks add column if not exists audio_url text;
-- preview_url: full public URL in the public track-previews bucket. Unlike
-- audio_path, this is meant to be freely playable by anyone, no signed URL,
-- no purchase required. A 15-second clip trimmed client-side at upload time
-- (see app/dashboard/UploadForm.tsx). Nullable, older tracks uploaded before
-- this feature will not have one.
alter table tracks add column if not exists preview_url text;

-- ============================================================================
-- 4. purchases: one row per completed Stripe checkout
-- ============================================================================
create table if not exists purchases (
  id uuid primary key default gen_random_uuid(),
  track_id uuid not null references tracks(id) on delete cascade,
  fan_id uuid references profiles(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'complete', 'refunded')),
  created_at timestamptz not null default now()
);

-- Phase 8: gift purchases. A gift purchase has no fan_id until the
-- recipient claims it via /gift/[token] (see app/actions/checkout.ts and
-- app/api/webhooks/stripe/route.ts).
alter table purchases add column if not exists gift_recipient_email text;
alter table purchases add column if not exists gift_claim_token uuid;
alter table purchases add column if not exists gift_claimed_at timestamptz;

create unique index if not exists purchases_gift_claim_token_key
  on purchases (gift_claim_token)
  where gift_claim_token is not null;

-- Checkout is anonymous (no login required to buy), so a purchase is not
-- always tied to a Fyby account.
alter table purchases alter column fan_id drop not null;

-- Buyer contact + payment-split bookkeeping, written by the Stripe webhook.
alter table purchases add column if not exists buyer_email text;
alter table purchases add column if not exists buyer_phone text;
alter table purchases add column if not exists amount_cents integer;
alter table purchases add column if not exists platform_fee_cents integer;
alter table purchases add column if not exists artist_payout_cents integer;
alter table purchases add column if not exists stripe_payment_intent_id text;

-- Stripe can redeliver the same webhook event more than once. This unique
-- index (partial, so multiple NULLs are fine) lets the webhook handler
-- detect "already processed this payment" and skip re-inserting the
-- purchase / re-transferring the artist's payout.
create unique index if not exists purchases_stripe_payment_intent_id_key
  on purchases (stripe_payment_intent_id)
  where stripe_payment_intent_id is not null;

-- ============================================================================
-- Row Level Security
-- ============================================================================
alter table profiles enable row level security;
alter table artists enable row level security;
alter table tracks enable row level security;
alter table purchases enable row level security;

-- profiles: a user can read their own profile, and anyone can read display_name
-- (needed to show artist names on the public storefront)
drop policy if exists "profiles are publicly readable" on profiles;
create policy "profiles are publicly readable"
  on profiles for select
  using (true);

drop policy if exists "users can insert their own profile" on profiles;
create policy "users can insert their own profile"
  on profiles for insert
  with check (auth.uid() = id);

drop policy if exists "users can update their own profile" on profiles;
create policy "users can update their own profile"
  on profiles for update
  using (auth.uid() = id);

-- artists: publicly readable (storefront + artist pages need names/bios),
-- but only the owning user can create/edit their artist row. Restricted to
-- is_active = true so a "canceled"/hidden artist page's row can't be read
-- anonymously either, even if some app-level query forgets to filter it out
-- — the owner can still always read their own row (needed for their own
-- dashboard while hidden, and to reactivate).
drop policy if exists "artists are publicly readable" on artists;
create policy "artists are publicly readable"
  on artists for select
  using (is_active = true or auth.uid() = user_id);

drop policy if exists "users can insert their own artist row" on artists;
create policy "users can insert their own artist row"
  on artists for insert
  with check (auth.uid() = user_id);

drop policy if exists "users can update their own artist row" on artists;
create policy "users can update their own artist row"
  on artists for update
  using (auth.uid() = user_id);

-- tracks: publicly readable (storefront), but only the owning artist can write
drop policy if exists "tracks are publicly readable" on tracks;
create policy "tracks are publicly readable"
  on tracks for select
  using (true);

drop policy if exists "artists can insert their own tracks" on tracks;
create policy "artists can insert their own tracks"
  on tracks for insert
  with check (
    artist_id in (select id from artists where user_id = auth.uid())
  );

drop policy if exists "artists can update their own tracks" on tracks;
create policy "artists can update their own tracks"
  on tracks for update
  using (
    artist_id in (select id from artists where user_id = auth.uid())
  );

drop policy if exists "artists can delete their own tracks" on tracks;
create policy "artists can delete their own tracks"
  on tracks for delete
  using (
    artist_id in (select id from artists where user_id = auth.uid())
  );

-- purchases: fans can read their own purchases (only meaningful when a fan
-- was logged in at checkout — anonymous purchases are looked up via the
-- Stripe checkout session instead, see app/success/page.tsx)
drop policy if exists "fans can read their own purchases" on purchases;
create policy "fans can read their own purchases"
  on purchases for select
  using (auth.uid() = fan_id);

-- ============================================================================
-- Signup trigger: creates the matching profiles (and, for artists, artists)
-- row as soon as someone confirms/creates an auth.users row. app/actions/
-- auth.ts passes `role` and `display_name` in signUp()'s options.data, which
-- Supabase stores on auth.users.raw_user_meta_data — this trigger reads it
-- from there.
-- ============================================================================
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, role, display_name)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'role', 'fan'),
    coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1))
  )
  on conflict (id) do nothing;

  if coalesce(new.raw_user_meta_data->>'role', 'fan') = 'artist' then
    insert into public.artists (user_id)
    values (new.id)
    on conflict (user_id) do nothing;
  end if;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Trigger-only: never callable through the API (/rest/v1/rpc).
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- ============================================================================
-- Storage: two buckets —
--   track-audio  (private) the actual paid audio file. No public policy;
--                access only via signed URLs minted server-side after a
--                verified purchase, or for the owning artist.
--   track-covers (public)  cover art. Fine to serve directly.
-- Both use a "<artist_id>/..." path convention, enforced by the insert
-- policies below.
-- ============================================================================
insert into storage.buckets (id, name, public)
values ('track-audio', 'track-audio', false)
on conflict (id) do update set public = excluded.public;

insert into storage.buckets (id, name, public)
values ('track-covers', 'track-covers', true)
on conflict (id) do update set public = excluded.public;

-- track-previews (public) the 15-second preview clip trimmed client-side at
-- upload (see lib/generatePreviewClip.ts / app/dashboard/UploadForm.tsx).
-- Freely playable, same "<artist_id>/..." path convention as covers.
insert into storage.buckets (id, name, public)
values ('track-previews', 'track-previews', true)
on conflict (id) do update set public = excluded.public;

drop policy if exists "artists upload their own audio" on storage.objects;
create policy "artists upload their own audio"
  on storage.objects for insert
  with check (
    bucket_id = 'track-audio'
    and (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
  );

drop policy if exists "artists read their own audio" on storage.objects;
create policy "artists read their own audio"
  on storage.objects for select
  using (
    bucket_id = 'track-audio'
    and (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
  );

drop policy if exists "artists upload their own covers" on storage.objects;
create policy "artists upload their own covers"
  on storage.objects for insert
  with check (
    bucket_id = 'track-covers'
    and (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
  );

drop policy if exists "covers are publicly readable" on storage.objects;
create policy "covers are publicly readable"
  on storage.objects for select
  using (bucket_id = 'track-covers');

drop policy if exists "artists upload their own previews" on storage.objects;
create policy "artists upload their own previews"
  on storage.objects for insert
  with check (
    bucket_id = 'track-previews'
    and (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
  );

drop policy if exists "previews are publicly readable" on storage.objects;
create policy "previews are publicly readable"
  on storage.objects for select
  using (bucket_id = 'track-previews');

-- Lets an artist take a track down (app/dashboard/TrackList.tsx) and have
-- its audio file actually removed from storage, not just orphaned.
drop policy if exists "artists delete their own audio" on storage.objects;
create policy "artists delete their own audio"
  on storage.objects for delete
  using (
    bucket_id = 'track-audio'
    and (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
  );

drop policy if exists "artists delete their own covers" on storage.objects;
create policy "artists delete their own covers"
  on storage.objects for delete
  using (
    bucket_id = 'track-covers'
    and (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
  );

drop policy if exists "artists delete their own previews" on storage.objects;
create policy "artists delete their own previews"
  on storage.objects for delete
  using (
    bucket_id = 'track-previews'
    and (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
  );
-- ============================================================================
-- Contributors: per-track collaborators with a royalty split, and the
-- payout ledger tracking what's owed to each of them per sale.
-- ============================================================================
create table if not exists contributors (
  id uuid primary key default gen_random_uuid(),
  track_id uuid not null references tracks(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table contributors add column if not exists name text not null;
alter table contributors add column if not exists email text;
alter table contributors add column if not exists phone text;
alter table contributors add column if not exists publishing_info text;
alter table contributors add column if not exists percentage numeric not null;

alter table contributors enable row level security;

drop policy if exists "artists manage contributors on their own tracks" on contributors;
create policy "artists manage contributors on their own tracks"
  on contributors for all
  using (
    track_id in (
      select t.id from tracks t
      join artists a on a.id = t.artist_id
      where a.user_id = auth.uid()
    )
  )
  with check (
    track_id in (
      select t.id from tracks t
      join artists a on a.id = t.artist_id
      where a.user_id = auth.uid()
    )
  );

-- Defense-in-depth: app/actions/contributors.ts checks the 100% cap before
-- writing (that's what gives the artist a clean inline error), but enforce
-- it here too so it can never be violated even if that check is bypassed.
create or replace function public.check_contributor_percentage_total()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  total numeric;
begin
  select coalesce(sum(percentage), 0) into total
  from contributors
  where track_id = new.track_id
    and id != coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid);

  if total + new.percentage > 100 then
    raise exception 'Contributor percentages for this track would exceed 100%% (existing %, plus new %)', total, new.percentage;
  end if;

  return new;
end;
$$;

drop trigger if exists enforce_contributor_percentage_total on contributors;
create trigger enforce_contributor_percentage_total
  before insert or update on contributors
  for each row execute function public.check_contributor_percentage_total();

create table if not exists contributor_payouts (
  id uuid primary key default gen_random_uuid(),
  contributor_id uuid not null references contributors(id) on delete cascade,
  purchase_id uuid references purchases(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table contributor_payouts add column if not exists amount_owed_cents integer;
alter table contributor_payouts add column if not exists status text not null default 'owed' check (status in ('owed', 'paid'));
alter table contributor_payouts add column if not exists paid_at timestamptz;

alter table contributor_payouts enable row level security;

drop policy if exists "artists read payouts for their own contributors" on contributor_payouts;
create policy "artists read payouts for their own contributors"
  on contributor_payouts for select
  using (
    contributor_id in (
      select c.id from contributors c
      join tracks t on t.id = c.track_id
      join artists a on a.id = t.artist_id
      where a.user_id = auth.uid()
    )
  );

drop policy if exists "artists update payouts for their own contributors" on contributor_payouts;
create policy "artists update payouts for their own contributors"
  on contributor_payouts for update
  using (
    contributor_id in (
      select c.id from contributors c
      join tracks t on t.id = c.track_id
      join artists a on a.id = t.artist_id
      where a.user_id = auth.uid()
    )
  );

-- ============================================================================
-- Albums: artist-curated bundles of existing tracks sold at a flat price.
-- ============================================================================
create table if not exists albums (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid not null references artists(id) on delete cascade,
  title text not null,
  cover_url text,
  price_cents integer not null,
  created_at timestamptz not null default now()
);

create table if not exists album_tracks (
  album_id uuid not null references albums(id) on delete cascade,
  track_id uuid not null references tracks(id) on delete cascade,
  track_order integer not null,
  primary key (album_id, track_id)
);

alter table purchases add column if not exists album_id uuid references albums(id);

alter table albums enable row level security;
alter table album_tracks enable row level security;

drop policy if exists "albums are publicly readable" on albums;
create policy "albums are publicly readable"
  on albums for select
  using (true);

drop policy if exists "artists manage their own albums" on albums;
create policy "artists manage their own albums"
  on albums for all
  using (artist_id in (select id from artists where user_id = auth.uid()))
  with check (artist_id in (select id from artists where user_id = auth.uid()));

drop policy if exists "album_tracks are publicly readable" on album_tracks;
create policy "album_tracks are publicly readable"
  on album_tracks for select
  using (true);

drop policy if exists "artists manage their own album_tracks" on album_tracks;
create policy "artists manage their own album_tracks"
  on album_tracks for all
  using (
    album_id in (
      select a.id from albums a
      join artists ar on ar.id = a.artist_id
      where ar.user_id = auth.uid()
    )
  )
  with check (
    album_id in (
      select a.id from albums a
      join artists ar on ar.id = a.artist_id
      where ar.user_id = auth.uid()
    )
  );

-- A single Stripe payment can now cover multiple tracks (an album), so the
-- old "one row per payment_intent, period" unique index has to become
-- "one row per (payment_intent, track)" — still blocks a true duplicate
-- webhook redelivery from double-inserting the same track's purchase row,
-- but no longer blocks the 2nd/3rd/... track of a legitimate album sale
-- that shares one payment_intent_id.
drop index if exists purchases_stripe_payment_intent_id_key;
create unique index if not exists purchases_stripe_payment_intent_track_key
  on purchases (stripe_payment_intent_id, track_id)
  where stripe_payment_intent_id is not null;


-- ============================================================================
-- Genre browsing + free-text tag + per-track AI disclosure (all optional).
-- Validity of `genre` against the fixed list (lib/genres.ts) is enforced at
-- the application layer (app/actions/upload.ts, app/actions/tracks.ts) —
-- same pattern as track pricing — rather than a DB check constraint, so the
-- genre list can grow without a migration.
-- ============================================================================
alter table tracks add column if not exists genre text;
alter table tracks add column if not exists custom_tag text;
alter table tracks add column if not exists ai_disclosure boolean not null default false;

-- ============================================================================
-- Booking requests: fans can inquire about booking an artist directly from
-- the artist's public page (app/artists/[id]/BookingForm.tsx) — no account
-- required to submit one, which is why the insert policy below is
-- intentionally public. Only the owning artist can ever read, update
-- (change status), or delete the requests they receive.
-- ============================================================================
create table if not exists booking_requests (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid not null references artists(id) on delete cascade,
  fan_name text not null,
  fan_email text not null,
  fan_phone text,
  event_date date,
  event_location text,
  message text not null,
  status text not null default 'new' check (status in ('new', 'contacted', 'booked', 'declined')),
  created_at timestamptz not null default now()
);

alter table booking_requests enable row level security;

drop policy if exists "anyone can submit a booking request" on booking_requests;
create policy "anyone can submit a booking request"
  on booking_requests for insert
  with check (true);

drop policy if exists "artists manage their own booking requests" on booking_requests;
create policy "artists manage their own booking requests"
  on booking_requests for all
  using (artist_id in (select id from artists where user_id = auth.uid()))
  with check (artist_id in (select id from artists where user_id = auth.uid()));

-- ============================================================================
-- AI disclosure upgrade: a plain yes/no isn't enough per the original Phase 5
-- spec — it's a required 3-way choice (see lib/aiDisclosure.ts). The `do`
-- block only runs the boolean->text conversion when the column is still the
-- original boolean type, so this stays safe to re-run on both a brand-new
-- project (where the earlier "add column if not exists ai_disclosure
-- boolean" above just ran) and the already-upgraded live project.
-- ============================================================================
do $$
begin
  if (
    select data_type from information_schema.columns
    where table_name = 'tracks' and column_name = 'ai_disclosure'
  ) = 'boolean' then
    alter table tracks alter column ai_disclosure drop default;
    alter table tracks alter column ai_disclosure type text
      using (case when ai_disclosure then 'ai_assisted' else 'human' end);
  end if;
end $$;

update tracks set ai_disclosure = 'human' where ai_disclosure is null;
alter table tracks alter column ai_disclosure set default 'human';
alter table tracks alter column ai_disclosure set not null;

alter table tracks drop constraint if exists tracks_ai_disclosure_check;
alter table tracks add constraint tracks_ai_disclosure_check
  check (ai_disclosure in ('human', 'ai_assisted', 'ai_generated'));

-- ============================================================================
-- Artist bio photo: shown near the bio on the public artist page
-- (app/artists/[id]/page.tsx) when present. Uploaded from the dashboard
-- (app/dashboard/BioManager.tsx) into its own public bucket, same
-- "<artist_id>/..." path convention as track covers/previews.
-- ============================================================================
alter table artists add column if not exists bio_photo_url text;

insert into storage.buckets (id, name, public)
values ('artist-photos', 'artist-photos', true)
on conflict (id) do update set public = excluded.public;

drop policy if exists "artists upload their own bio photo" on storage.objects;
create policy "artists upload their own bio photo"
  on storage.objects for insert
  with check (
    bucket_id = 'artist-photos'
    and (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
  );

drop policy if exists "bio photos are publicly readable" on storage.objects;
create policy "bio photos are publicly readable"
  on storage.objects for select
  using (bucket_id = 'artist-photos');

drop policy if exists "artists delete their own bio photo" on storage.objects;
create policy "artists delete their own bio photo"
  on storage.objects for delete
  using (
    bucket_id = 'artist-photos'
    and (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
  );

-- ============================================================================
-- Artist photo gallery: up to 4 photos an artist can show on their public
-- page (app/artists/[id]/page.tsx), managed from the dashboard
-- (app/dashboard/GalleryManager.tsx). Stored as a plain array of public URLs
-- (order = display order) in the same "artist-photos" bucket as the bio
-- photo above — that bucket's policies are scoped by folder (artist id),
-- not filename, so no new storage policies are needed for it.
-- ============================================================================
alter table artists add column if not exists gallery_urls text[] not null default '{}';

-- ============================================================================
-- Generic Fyby cover art: every track published from here on gets a real
-- cover_url even if the artist didn't upload one (see app/actions/upload.ts
-- and lib/defaultCover.ts) — song and artwork are meant to travel together,
-- either the artist's own art (including any artwork already embedded in
-- the audio file itself, see lib/extractEmbeddedArtwork.ts) or this
-- fallback, never nothing. Backfilling here so tracks published before this
-- default existed match too, instead of some tracks having art and others
-- none.
-- ============================================================================
update tracks set cover_url = '/fyby-default-cover.svg' where cover_url is null;

-- ============================================================================
-- Artist bio music video — a paid add-on (see app/actions/video.ts and
-- lib/videoTiers.ts for the three Stripe-unlocked tiers: link, upload,
-- both). video_tier is set by the webhook once the unlock payment
-- completes; bio_video_url/bio_video_type describe whatever the artist has
-- actually added, if anything, under that tier. video_content_agreed
-- records that they accepted the content policy (lib/videoPolicy.ts) the
-- last time they saved a video.
-- ============================================================================
alter table artists add column if not exists video_tier text check (video_tier in ('link', 'upload', 'both'));
alter table artists add column if not exists bio_video_url text;
alter table artists add column if not exists bio_video_type text check (bio_video_type in ('link', 'upload'));
alter table artists add column if not exists video_content_agreed boolean not null default false;
alter table artists add column if not exists video_unlocked_at timestamptz;

-- Enforcement side of the content policy: anyone (fan or not) can report a
-- video from the public artist page (app/artists/[id]/ReportVideoButton.tsx
-- -> app/actions/video.ts's reportVideo); only an admin can read/act on
-- reports (app/admin/videos/page.tsx, via the service-role client — same
-- pattern as flagged_uploads, so no select/update policy is needed here).
create table if not exists reported_videos (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid not null references artists(id) on delete cascade,
  video_url text,
  status text not null default 'pending' check (status in ('pending', 'dismissed', 'removed')),
  created_at timestamptz not null default now()
);

alter table reported_videos enable row level security;

drop policy if exists "anyone can report a video" on reported_videos;
create policy "anyone can report a video"
  on reported_videos for insert
  with check (true);

-- Uploaded bio videos live here (the "link" tier never touches storage at
-- all — it's just a URL to someone else's host). Public + folder-scoped RLS,
-- same shape as the "artist-photos" bucket above.
insert into storage.buckets (id, name, public)
values ('artist-videos', 'artist-videos', true)
on conflict (id) do update set public = excluded.public;

drop policy if exists "artists upload their own bio video" on storage.objects;
create policy "artists upload their own bio video"
  on storage.objects for insert
  with check (
    bucket_id = 'artist-videos'
    and (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
  );

drop policy if exists "bio videos are publicly readable" on storage.objects;
create policy "bio videos are publicly readable"
  on storage.objects for select
  using (bucket_id = 'artist-videos');

drop policy if exists "artists delete their own bio video" on storage.objects;
create policy "artists delete their own bio video"
  on storage.objects for delete
  using (
    bucket_id = 'artist-videos'
    and (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
  );

-- ============================================================================
-- Phase 5 addendum: subgenre depth + a genre-suggestion queue.
--
-- Subgenres nest under three existing top-level genres (see lib/genres.ts's
-- SUBGENRES map) and, like `genre` itself, are validated at the app layer
-- rather than a DB constraint so the list can grow without a migration —
-- `subgenre` is just another unconstrained text column.
--
-- The top-level genre list stays the fixed set in lib/genres.ts (unchanged,
-- so existing tracks' genre values keep matching), but an artist can now
-- suggest one that isn't on it. A suggestion lands in `genre_suggestions` as
-- 'pending' and does NOT become selectable on its own — an admin reviews it
-- at /admin/genres (restricted the same way as /admin/flagged and
-- /admin/videos) and, on approval, its name is copied into `approved_genres`,
-- which the upload form and storefront read alongside the fixed list.
-- ============================================================================
alter table tracks add column if not exists subgenre text;

create table if not exists genre_suggestions (
  id uuid primary key default gen_random_uuid(),
  suggested_by uuid references profiles(id),
  suggested_name text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);

alter table genre_suggestions enable row level security;

drop policy if exists "logged in users can suggest a genre" on genre_suggestions;
create policy "logged in users can suggest a genre"
  on genre_suggestions for insert
  with check (auth.uid() is not null and suggested_by = auth.uid());

create table if not exists approved_genres (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  created_at timestamptz not null default now()
);

alter table approved_genres enable row level security;

drop policy if exists "approved genres are publicly readable" on approved_genres;
create policy "approved genres are publicly readable"
  on approved_genres for select
  using (true);

-- ============================================================================
-- Phase 5: "Verified Human+AI" certification — a paid, admin-reviewed badge
-- distinct from the self-reported ai_disclosure 3-way choice above. An
-- artist pays a flat review fee (lib/verification.ts, app/actions/
-- verification.ts) and writes a note about their own human involvement; an
-- admin approves or rejects it at /admin/verifications
-- (app/actions/admin.ts). No RLS changes needed — tracks is already publicly
-- readable and only the owning artist can already update their own tracks
-- (see the policies above); the admin actions use the service-role client,
-- same as every other moderation queue in this file.
-- ============================================================================
alter table tracks add column if not exists verification_status text not null default 'none';
alter table tracks drop constraint if exists tracks_verification_status_check;
alter table tracks add constraint tracks_verification_status_check
  check (verification_status in ('none', 'pending', 'approved', 'rejected'));
alter table tracks add column if not exists verification_note text;
alter table tracks add column if not exists verification_requested_at timestamptz;
alter table tracks add column if not exists verification_decided_at timestamptz;

-- ============================================================================
-- Refunds & disputes (app/api/webhooks/stripe/route.ts). stripe_transfer_id
-- records which Stripe Transfer paid the artist for a purchase (an album's
-- tracks share one, since they're paid out in a single combined transfer) —
-- that id is what lets a refund/dispute reverse the exact transfer instead of
-- guessing. 'disputed' is a third status alongside 'refunded': app/library/
-- page.tsx and app/api/stream/[trackId]/route.ts already gate access on
-- status = 'complete', so a purchase landing on either one drops access
-- automatically with no separate check needed.
-- ============================================================================
alter table purchases add column if not exists stripe_transfer_id text;

alter table purchases drop constraint if exists purchases_status_check;
alter table purchases add constraint purchases_status_check
  check (status in ('pending', 'complete', 'refunded', 'disputed'));

-- A contributor payout already flipped to 'paid' came out of the artist's
-- own pocket, not the platform's Stripe balance — a refund can't claw that
-- back automatically, so only a still-'owed' row can become 'voided'.
alter table contributor_payouts drop constraint if exists contributor_payouts_status_check;
alter table contributor_payouts add constraint contributor_payouts_status_check
  check (status in ('owed', 'paid', 'voided'));

-- Which specific Stripe transfer paid the artist for this purchase, net of
-- anything diverted straight to Stripe-onboarded contributors (see the next
-- section) — kept separate from the gross artist_payout_cents (the whole
-- 80% share before any contributor split) so a refund/dispute reverses the
-- exact amount actually sent, not the gross figure.
alter table purchases add column if not exists artist_net_payout_cents integer;

-- ============================================================================
-- Contributor payouts via Stripe: a contributor doesn't have a Fyby login,
-- so getting them connected to receive direct payouts happens through a
-- durable, unguessable link (app/contributor-onboard/[token]) instead of an
-- authenticated flow — onboarding_token is that link's only credential. The
-- artist copies/sends the link to the contributor themselves (see
-- app/dashboard/ContributorManager.tsx); there's no email-sending
-- infrastructure in this app to deliver it automatically.
--
-- Once a contributor has stripe_account_id set, the webhook
-- (app/api/webhooks/stripe/route.ts's payContributorsAndRecordPayouts) pays
-- their share directly out of the same charge as the artist's own transfer,
-- and only the remainder goes to the artist — instead of the old
-- bookkeeping-only "owed" ledger the artist had to settle by hand. A
-- contributor who never connects keeps working exactly the old way.
-- ============================================================================
alter table contributors add column if not exists stripe_account_id text;
alter table contributors add column if not exists onboarding_token uuid not null default gen_random_uuid();
create unique index if not exists contributors_onboarding_token_key on contributors (onboarding_token);

-- Lets a refund/dispute reverse a contributor's direct Stripe payout the
-- same way it reverses the artist's own transfer.
alter table contributor_payouts add column if not exists stripe_transfer_id text;

-- ============================================================================
-- In-app notifications: a lightweight per-user feed (new sale, new booking
-- request, a sale getting refunded/disputed) shown via the bell in the
-- dashboard header (app/NotificationBell.tsx). Only ever written by
-- server-side code using the service-role client (the webhook, server
-- actions) — there's deliberately no insert policy, so no client role can
-- write one for themselves.
-- ============================================================================
create table if not exists notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  type text not null,
  title text not null,
  body text,
  link text,
  read boolean not null default false,
  created_at timestamptz not null default now()
);

alter table notifications enable row level security;

drop policy if exists "users read their own notifications" on notifications;
create policy "users read their own notifications"
  on notifications for select
  using (auth.uid() = user_id);

drop policy if exists "users update their own notifications" on notifications;
create policy "users update their own notifications"
  on notifications for update
  using (auth.uid() = user_id);

-- ============================================================================
-- Content moderation: an admin (app/admin/moderation/page.tsx,
-- app/actions/admin.ts's freezeTrack/unfreezeTrack) can pull an inappropriate
-- track down without deleting it — same "hide, don't destroy" idea as
-- artists.is_active. A frozen track disappears from the storefront, AI Music
-- page, the artist's public page, and the embed widget, and can't be bought
-- (even via a stale link) — but a fan who already bought it keeps their
-- download, same as a canceled artist's past sales. The reason is stored so
-- it can be shown back to the artist, both in their catalog and in the
-- notification freezing sends them (see createNotification in
-- app/actions/admin.ts).
-- ============================================================================
alter table tracks add column if not exists frozen boolean not null default false;
alter table tracks add column if not exists frozen_reason text;
alter table tracks add column if not exists frozen_at timestamptz;

-- Self-declared at upload (UploadForm.tsx), shown as a badge everywhere a
-- track is listed (storefront, artist page, embed widget) so a listener
-- knows before they hit play — same spirit as the AI disclosure badge, just
-- a plain boolean instead of a 3-way choice.
alter table tracks add column if not exists explicit boolean not null default false;

-- A fan reaching out from an artist's page (BookingForm.tsx) might mean a
-- live-performance booking, a collaboration request, or both — inquiry_type
-- records which, so the artist's dashboard can show it and the notification
-- copy can say the right thing instead of assuming every request is a gig.
alter table booking_requests add column if not exists inquiry_type text not null default 'booking';
alter table booking_requests drop constraint if exists booking_requests_inquiry_type_check;
alter table booking_requests add constraint booking_requests_inquiry_type_check
  check (inquiry_type in ('booking', 'collaboration', 'both'));

-- ============================================================================
-- Artist social links: shown on the public artist page (app/artists/[id]/
-- page.tsx) so fans can follow the artist on other platforms. Each is
-- optional free-text (validated as a URL at the app layer in
-- app/actions/artist.ts's updateSocialLinks), rather than a JSON blob,
-- since there's a small fixed set of platforms for now.
-- ============================================================================
-- Which subscription plan the artist is on, and so what cut Fyby takes from
-- their sales. The rates live in lib/plans.ts (Free 20%, Artist 10%, Pro 5%);
-- a plan buys that cut down rather than adding features on top of it.
--
-- Defaults to 'free' so every existing artist keeps exactly the deal they
-- have today with no backfill, and the check constraint keeps the column in
-- step with lib/plans.ts's Plan type. plan_subscription_id is the Stripe
-- subscription behind a paid plan -- the artist paying Fyby, which is a
-- different thing from artist_subscriptions (a fan paying an artist).
alter table artists add column if not exists plan text not null default 'free'
  check (plan in ('free', 'artist', 'pro'));
alter table artists add column if not exists plan_updated_at timestamptz;
alter table artists add column if not exists plan_subscription_id text;

alter table artists add column if not exists facebook_url text;
alter table artists add column if not exists tiktok_url text;
alter table artists add column if not exists instagram_url text;
alter table artists add column if not exists twitter_url text;

-- ============================================================================
-- Super Fan subscriptions: $9/month recurring support for a specific artist
-- (see app/actions/superfan.ts's startSuperFanCheckout). Status mirrors the
-- Stripe subscription's own status rather than duplicating its logic, kept
-- in sync by a dedicated webhook destination at
-- app/api/webhooks/stripe-subscriptions/route.ts -- separate from the main
-- one-time-purchase webhook, same pattern as the existing refunds/disputes
-- destination above. referred_by_fan_id is set at checkout time when the
-- fan arrived via another fan's referral link (?ref=<fan_id> on the artist
-- page) -- reward logic isn't built yet, this just logs who gets credit.
-- ============================================================================
create table if not exists artist_subscriptions (
    id uuid primary key default gen_random_uuid(),
    fan_id uuid references profiles(id) not null,
    artist_id uuid references artists(id) not null,
    stripe_subscription_id text unique not null,
    stripe_customer_id text not null,
    status text not null default 'active',
    current_period_end timestamptz,
    referred_by_fan_id uuid references profiles(id),
    created_at timestamptz default now(),
    unique (fan_id, artist_id)
  );
alter table artist_subscriptions enable row level security;

drop policy if exists "Fans can view their own super fan subscriptions" on artist_subscriptions;
create policy "Fans can view their own super fan subscriptions"
  on artist_subscriptions for select
  using (fan_id = auth.uid());

drop policy if exists "Artists can view their own super fan subscribers" on artist_subscriptions;
create policy "Artists can view their own super fan subscribers"
  on artist_subscriptions for select
  using (artist_id in (select id from artists where user_id = auth.uid()));

-- One-time monetary gifts a fan sends directly to an artist, separate from
-- buying a track/album or subscribing. Recorded once Stripe confirms
-- payment -- see app/actions/superfan.ts's startGiftCheckout and the
-- matching checkout.session.completed branch in
-- app/api/webhooks/stripe/route.ts (a gift is a one-time payment, so it
-- rides the existing one-time-purchase webhook rather than the new
-- subscriptions one).
create table if not exists gifts (
    id uuid primary key default gen_random_uuid(),
    fan_id uuid references profiles(id),
    artist_id uuid references artists(id) not null,
    amount_cents integer not null,
    message text,
    stripe_payment_intent_id text unique,
    created_at timestamptz default now()
  );
-- The platform's cut and the artist's share of a gift, plus the Stripe
-- transfer that actually moved the artist's share to their connected
-- account. Recorded by the gift branch in app/api/webhooks/stripe/route.ts,
-- which applies the same 20% platform fee a track or album sale takes.
-- Added as alters rather than baked into the create above so re-running this
-- file on a project that already has a gifts table picks them up too.
alter table gifts add column if not exists platform_fee_cents integer;
alter table gifts add column if not exists artist_payout_cents integer;
alter table gifts add column if not exists stripe_transfer_id text;

-- Set when a gift's charge is refunded or its dispute is lost, at which point
-- the artist's transfer is reversed (see reverseNonPurchasePayouts in
-- app/api/webhooks/stripe/route.ts). Also what stops that reversal running
-- twice when charge.refunded and charge.dispute.closed both fire for the
-- same payment intent.
alter table gifts add column if not exists refunded_at timestamptz;

alter table gifts enable row level security;

drop policy if exists "Fans can view their own gifts" on gifts;
create policy "Fans can view their own gifts"
  on gifts for select
  using (fan_id = auth.uid());

drop policy if exists "Artists can view gifts sent to them" on gifts;
create policy "Artists can view gifts sent to them"
  on gifts for select
  using (artist_id in (select id from artists where user_id = auth.uid()));

-- ============================================================================
-- Super Fan subscription payouts
-- ============================================================================
-- One row per paid subscription invoice, recording the artist's share of that
-- month's $9 and the Stripe transfer that moved it to their connected
-- account. Written by the invoice.payment_succeeded branch in
-- app/api/webhooks/stripe-subscriptions/route.ts.
--
-- Deliberately keyed on stripe_subscription_id (text) rather than a foreign
-- key to artist_subscriptions: Stripe does not guarantee that
-- customer.subscription.created is delivered before the first invoice's
-- payment_succeeded, so the artist_subscriptions row may not exist yet when
-- the first payout is recorded. The unique stripe_invoice_id is what makes a
-- redelivered invoice event safe -- one invoice can only ever be paid out
-- once.
--
-- status: 'paid'   -- transferred to the artist's connected account
--         'unpaid' -- artist has no connected account; owed, settle by hand
--         'failed' -- the Stripe transfer itself errored; needs a look
create table if not exists subscription_payouts (
    id uuid primary key default gen_random_uuid(),
    artist_id uuid references artists(id) not null,
    fan_id uuid references profiles(id),
    stripe_subscription_id text,
    stripe_invoice_id text unique not null,
    stripe_payment_intent_id text,
    stripe_transfer_id text,
    amount_cents integer not null,
    platform_fee_cents integer not null,
    artist_payout_cents integer not null,
    status text not null default 'unpaid',
    created_at timestamptz default now()
  );
alter table subscription_payouts enable row level security;

drop policy if exists "Artists can view their own subscription payouts" on subscription_payouts;
create policy "Artists can view their own subscription payouts"
  on subscription_payouts for select
  using (artist_id in (select id from artists where user_id = auth.uid()));

drop policy if exists "Fans can view their own subscription payments" on subscription_payouts;
create policy "Fans can view their own subscription payments"
  on subscription_payouts for select
  using (fan_id = auth.uid());

-- Two-way video exchange: private videos an artist and their Super Fans send
-- back and forth (see app/actions/superfan.ts's sendExchangeVideo, and the
-- private "superfan-videos" storage bucket below). Each row is one video,
-- not a full thread object -- the thread for a given artist/fan pair is
-- just "every row with that artist_id and fan_id", ordered by created_at.
-- ============================================================================
create table if not exists video_exchanges (
    id uuid primary key default gen_random_uuid(),
    artist_id uuid not null references artists(id) on delete cascade,
    fan_id uuid not null references profiles(id) on delete cascade,
    sender_role text not null check (sender_role in ('artist', 'fan')),
    video_url text not null,
    message text,
    created_at timestamptz not null default now()
  );

alter table video_exchanges enable row level security;

drop policy if exists "artists and fans can read their own video exchange thread" on video_exchanges;
create policy "artists and fans can read their own video exchange thread"
  on video_exchanges for select
  using (
      fan_id = auth.uid()
      or artist_id in (select id from artists where user_id = auth.uid())
    );

-- A fan can only send a video while their $9/month subscription to that
-- specific artist is active -- checked here, not just in the app layer, so
-- a lapsed Super Fan genuinely loses the ability to send even if the UI
-- somehow still shows the form.
drop policy if exists "active super fans can send a video" on video_exchanges;
create policy "active super fans can send a video"
  on video_exchanges for insert
  with check (
      sender_role = 'fan'
      and fan_id = auth.uid()
      and artist_id in (
        select artist_id from artist_subscriptions
        where fan_id = auth.uid() and status = 'active'
      )
    );

drop policy if exists "artists can send a video to their own super fans" on video_exchanges;
create policy "artists can send a video to their own super fans"
  on video_exchanges for insert
  with check (
      sender_role = 'artist'
      and artist_id in (select id from artists where user_id = auth.uid())
    );

-- Private bucket -- unlike the public track-covers/artist-photos buckets
-- above, these videos are meant for exactly two people. Path convention is
-- "<artist_id>/<fan_id>/<filename>", which lets the policies below scope
-- access by folder the same way the public buckets scope by artist_id
-- alone, just one level deeper.
insert into storage.buckets (id, name, public)
values ('superfan-videos', 'superfan-videos', false)
on conflict (id) do update set public = excluded.public;

drop policy if exists "video exchange participants can read" on storage.objects;
create policy "video exchange participants can read"
  on storage.objects for select
  using (
      bucket_id = 'superfan-videos'
      and (
        (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
        or (storage.foldername(name))[2] = auth.uid()::text
      )
    );

drop policy if exists "video exchange participants can upload" on storage.objects;
create policy "video exchange participants can upload"
  on storage.objects for insert
  with check (
      bucket_id = 'superfan-videos'
      and (
        (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
        or (
          (storage.foldername(name))[2] = auth.uid()::text
          and (storage.foldername(name))[1] in (
            select artist_id::text from artist_subscriptions
            where fan_id = auth.uid() and status = 'active'
          )
        )
      )
    );
-- ============================================================================
-- Artist Hub (Phase 7): a flexible list of custom links, a plain-text tour
-- dates block, and a mailing-list opt-in -- all managed from the dashboard
-- and rendered on the public artist page (app/artists/[id]/page.tsx).
-- custom_links is a JSON array of {label, url} objects rather than its own
-- table since it's small, artist-owned, and has no relational shape worth
-- normalizing (no querying "all artists with a link to X").
-- ============================================================================
alter table artists add column if not exists custom_links jsonb not null default '[]'::jsonb;
alter table artists add column if not exists tour_dates text;
alter table artists add column if not exists mailing_list_enabled boolean not null default true;
-- Mailing-list signups from an artist's public page. Public insert (anyone
-- can sign up, logged in or not -- mirrors "anyone can submit a booking
-- request" below), artist-only read, matching the booking_requests pattern
-- this app already uses for fan-submitted forms.
create table if not exists artist_fans (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid not null references artists(id) on delete cascade,
  fan_email text not null,
  created_at timestamptz not null default now()
);
alter table artist_fans add column if not exists referred_by_fan_id uuid references profiles(id) on delete set null;
-- One signup per email per artist -- resubmitting the same address on a
-- page revisit shouldn't create duplicate rows. Plain columns (not
-- lower(fan_email)) so app/actions/artistHub.ts's upsert onConflict can
-- target it directly -- the action lowercases fan_email itself before the
-- write, so this still catches a same-address-different-case resubmit.
create unique index if not exists artist_fans_artist_email_key on artist_fans (artist_id, fan_email);

alter table artist_fans enable row level security;
drop policy if exists "anyone can join an artist's mailing list" on artist_fans;
create policy "anyone can join an artist's mailing list"
  on artist_fans for insert
  with check (true);
drop policy if exists "artists manage their own mailing list" on artist_fans;

create policy "artists can view their own mailing list"
  on artist_fans for select
  using (artist_id in (select id from artists where user_id = auth.uid()));

create policy "artists can update their own mailing list"
  on artist_fans for update
  using (artist_id in (select id from artists where user_id = auth.uid()));

create policy "artists can delete their own mailing list"
  on artist_fans for delete
  using (artist_id in (select id from artists where user_id = auth.uid()));

-- ============================================================================
-- Phase 9: artist follows, powering the personalized "For You" tab on
-- /discover (app/discover/page.tsx)
-- ============================================================================
-- A fan explicitly following an artist (app/artists/[id]/FollowButton.tsx),
-- separate from artist_fans (the mailing list) and artist_subscriptions (paid
-- Super Fan support) -- this is just "show me more from this artist" with no
-- money or email involved. app/discover/page.tsx unions this with the
-- artist_id behind the fan's own completed purchases to build the "For You"
-- feed; a fan with neither yet falls back to the recency feed there.
create table if not exists artist_follows (
  id uuid primary key default gen_random_uuid(),
  fan_id uuid not null references profiles(id) on delete cascade,
  artist_id uuid not null references artists(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (fan_id, artist_id)
);

alter table artist_follows enable row level security;

drop policy if exists "fans manage their own follows" on artist_follows;
create policy "fans manage their own follows"
  on artist_follows for all
  using (fan_id = auth.uid())
  with check (fan_id = auth.uid());

-- Artists can see who follows them (follower counts, etc.) without seeing
-- any other fan's rows -- this is additive with the policy above, not a
-- replacement for it (multiple select policies on the same table combine
-- with OR).
drop policy if exists "artists can read their own followers" on artist_follows;
create policy "artists can read their own followers"
  on artist_follows for select
  using (artist_id in (select id from artists where user_id = auth.uid()));

-- ============================================================================
-- Phase 10: Fyby Radio ("the radio station where every song has a Buy
-- button"). See lib/radio.ts for station and rotation rules, and
-- app/api/radio/* for the routes.
-- ============================================================================
-- radio_opt_in: the artist's consent for this track to play in full on Fyby
-- Radio. Defaults false so nothing plays without the artist checking the box
-- (on upload, or later from their catalog). radio_opted_in_at records when
-- consent was given. mood is an optional tag (lib/radio.ts MOODS), validated
-- at the app layer like genre.
alter table tracks add column if not exists radio_opt_in boolean not null default false;
alter table tracks add column if not exists radio_opted_in_at timestamptz;
alter table tracks add column if not exists mood text;

create index if not exists tracks_radio_opt_in_idx on tracks (radio_opt_in) where radio_opt_in;

-- One row per song served by the radio player ('play') and per Buy tap from
-- the player ('buy_click'). Written only by the server (service role) in
-- app/api/radio/next and app/api/radio/event, so there is no public insert
-- policy. Artists can read events for their own tracks, for future
-- radio analytics on the dashboard.
create table if not exists radio_events (
  id uuid primary key default gen_random_uuid(),
  track_id uuid not null references tracks(id) on delete cascade,
  station text,
  event text not null check (event in ('play', 'buy_click')),
  session_id text,
  fan_id uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists radio_events_track_created_idx on radio_events (track_id, created_at desc);

alter table radio_events enable row level security;

drop policy if exists "artists can read radio events for their own tracks" on radio_events;
create policy "artists can read radio events for their own tracks"
  on radio_events for select
  using (track_id in (
    select t.id from tracks t join artists a on a.id = t.artist_id where a.user_id = auth.uid()
  ));

-- Radio Premieres: paid heavy rotation for a song on Fyby Radio, plus a spot
-- on the homepage's "Premiering now" row. Tiers and prices live in
-- lib/radio.ts (PREMIERE_TIERS). A row is only written once the premiere is
-- real: by the Stripe webhook after payment (metadata.type =
-- "radio_premiere"), or directly for a Pro artist's free 7-day premiere
-- (app/actions/radioPremiere.ts). stripe_session_id is unique so a retried
-- webhook can't create a second premiere. amount_cents = 0 marks a free Pro
-- premiere, which is how the Pro limit (one every 60 days) is counted.
create table if not exists radio_premieres (
  id uuid primary key default gen_random_uuid(),
  track_id uuid not null references tracks(id) on delete cascade,
  artist_id uuid not null references artists(id) on delete cascade,
  tier text not null check (tier in ('week', 'two_weeks', 'month')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  amount_cents integer not null default 0,
  stripe_session_id text unique,
  created_at timestamptz not null default now()
);

create index if not exists radio_premieres_active_idx on radio_premieres (ends_at, starts_at);

alter table radio_premieres enable row level security;

drop policy if exists "artists can read their own radio premieres" on radio_premieres;
create policy "artists can read their own radio premieres"
  on radio_premieres for select
  using (artist_id in (select id from artists where user_id = auth.uid()));

-- ============================================================================
-- Fyby TV (Phase 10): the homepage video player. See lib/fybyTv.ts.
-- category 'whats_new' / 'how_to' rows are Fyby's own videos, added by the
-- admin at /admin/fyby-tv. category 'premiere' rows are artist music-video
-- premieres, Pro plan only, written by the Stripe webhook after payment
-- (metadata.type = "video_premiere"); stripe_session_id is unique so a
-- retried webhook can't create two. All reads and writes go through the
-- server (service role); artists can read their own premieres.
-- ============================================================================
create table if not exists fyby_tv_videos (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in ('whats_new', 'how_to', 'premiere')),
  title text not null,
  description text,
  video_url text not null,
  artist_id uuid references artists(id) on delete cascade,
  track_id uuid references tracks(id) on delete set null,
  starts_at timestamptz,
  ends_at timestamptz,
  tier text check (tier in ('week', 'two_weeks', 'month')),
  amount_cents integer not null default 0,
  stripe_session_id text unique,
  published boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists fyby_tv_videos_category_idx on fyby_tv_videos (category, published, sort_order);

alter table fyby_tv_videos enable row level security;

drop policy if exists "artists can read their own fyby tv premieres" on fyby_tv_videos;
create policy "artists can read their own fyby tv premieres"
  on fyby_tv_videos for select
  using (artist_id in (select id from artists where user_id = auth.uid()));
-- ============================================================================
-- Pre-orders (lib/preorder.ts): a track published with a future release_at
-- can be bought straight away, but its full audio stays locked
-- (app/api/stream/[trackId]) and it stays off Fyby Radio
-- (lib/radioCatalog.ts) until that moment. Null = released.
-- ============================================================================
alter table tracks add column if not exists release_at timestamptz;

-- ============================================================================
-- Beat & sync licensing (lib/licensing.ts). Per-track opt-in plus a price
-- per tier; a null price means that tier isn't offered. Non-exclusive only.
-- ============================================================================
alter table tracks add column if not exists license_enabled boolean not null default false;
alter table tracks add column if not exists license_beat_cents integer
  check (license_beat_cents is null or license_beat_cents > 0);
alter table tracks add column if not exists license_standard_cents integer
  check (license_standard_cents is null or license_standard_cents > 0);
alter table tracks add column if not exists license_commercial_cents integer
  check (license_commercial_cents is null or license_commercial_cents > 0);

-- One row per license sold, written by the "license" branch of
-- app/api/webhooks/stripe/route.ts once Stripe confirms payment. Mirrors the
-- money columns on purchases; the unique payment intent is what makes a
-- redelivered webhook safe. Rows are only ever written by the service role.
create table if not exists license_purchases (
  id uuid primary key default gen_random_uuid(),
  track_id uuid not null references tracks(id) on delete restrict,
  artist_id uuid not null references artists(id) on delete restrict,
  buyer_id uuid not null references profiles(id) on delete restrict,
  tier text not null check (tier in ('beat', 'standard', 'commercial')),
  licensee_name text not null,
  project_description text,
  buyer_email text,
  amount_cents integer not null,
  platform_fee_cents integer not null,
  artist_payout_cents integer not null,
  artist_net_payout_cents integer,
  fyby_day boolean not null default false,
  stripe_payment_intent_id text unique,
  stripe_transfer_id text,
  status text not null default 'complete' check (status in ('complete', 'disputed', 'refunded')),
  created_at timestamptz not null default now()
);

create index if not exists license_purchases_buyer_idx on license_purchases (buyer_id);
create index if not exists license_purchases_artist_idx on license_purchases (artist_id);

alter table license_purchases enable row level security;

drop policy if exists "buyers can view their own licenses" on license_purchases;
create policy "buyers can view their own licenses"
  on license_purchases for select
  using (buyer_id = auth.uid());

drop policy if exists "artists can view licenses sold for their tracks" on license_purchases;
create policy "artists can view licenses sold for their tracks"
  on license_purchases for select
  using (artist_id in (select id from artists where user_id = auth.uid()));

-- Contributor royalties on a license sale use the same ledger as track
-- sales; a row points at exactly one of purchase_id or license_purchase_id.
alter table contributor_payouts add column if not exists license_purchase_id uuid
  references license_purchases(id) on delete set null;

-- Older databases have NOT NULLs here that block every split from recording
-- (see fix_contributor_payouts_not_null.sql).
alter table contributor_payouts alter column purchase_id drop not null;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'contributor_payouts'
      and column_name = 'amount_cents'
  ) then
    alter table public.contributor_payouts alter column amount_cents drop not null;
  end if;
end $$;

-- ============================================================================
-- Merch Booth (Phase 10): print-on-demand merch printed and shipped by
-- Printful. An artist lists a product (one Printful catalog item in one
-- color, with their design file); a fan pays at Fyby checkout; the Stripe
-- webhook records a merch_orders row, sends the order to Printful, and
-- transfers the artist's share. Fee math lives in lib/merch.ts.
-- ============================================================================
create table if not exists merch_products (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid not null references artists(id) on delete cascade,
  -- Key into lib/merchCatalog.ts (tee, hoodie, hat, tote, mug).
  product_key text not null,
  color text not null,
  title text not null,
  description text,
  -- Public URL of the artist's print file in the merch-designs bucket.
  -- Printful downloads it from here when an order is placed.
  design_url text not null,
  -- Price of the base size. Bigger sizes add Printful's own size upcharge
  -- on top, so the artist's profit is the same on every size.
  price_cents integer not null check (price_cents > 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists merch_products_artist_idx on merch_products (artist_id);

alter table merch_products enable row level security;

drop policy if exists "active merch is publicly readable" on merch_products;
create policy "active merch is publicly readable"
  on merch_products for select
  using (active = true or artist_id in (select id from artists where user_id = auth.uid()));

drop policy if exists "artists manage their own merch" on merch_products;
create policy "artists manage their own merch"
  on merch_products for all
  using (artist_id in (select id from artists where user_id = auth.uid()))
  with check (artist_id in (select id from artists where user_id = auth.uid()));

-- One row per paid checkout. Written only by the Stripe webhook (service
-- role); there is deliberately no insert/update policy.
create table if not exists merch_orders (
  id uuid primary key default gen_random_uuid(),
  product_id uuid references merch_products(id) on delete set null,
  artist_id uuid not null references artists(id) on delete cascade,
  fan_id uuid references profiles(id) on delete set null,
  buyer_email text,
  product_title text not null,
  variant_id integer not null,
  variant_label text not null,
  quantity integer not null check (quantity > 0),
  unit_price_cents integer not null,
  unit_cost_cents integer not null,
  shipping_cents integer not null default 0,
  amount_cents integer not null,
  platform_fee_cents integer not null,
  -- Estimated Stripe card fee on the whole charge, and the artist's half of
  -- it (the fan's half is already inside unit_price_cents). See lib/merch.ts.
  card_fee_cents integer not null default 0,
  artist_card_share_cents integer not null default 0,
  artist_payout_cents integer not null,
  plan text,
  shipping_address jsonb,
  stripe_session_id text not null unique,
  stripe_payment_intent_id text,
  stripe_transfer_id text,
  printful_order_id text,
  status text not null default 'paid' check (status in (
    'paid', 'sent_to_printer', 'test_mode', 'print_failed', 'shipped', 'disputed', 'refunded'
  )),
  carrier text,
  tracking_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists merch_orders_artist_idx on merch_orders (artist_id);
create index if not exists merch_orders_fan_idx on merch_orders (fan_id);
create index if not exists merch_orders_payment_intent_idx on merch_orders (stripe_payment_intent_id);

alter table merch_orders enable row level security;

drop policy if exists "artists view their own merch orders" on merch_orders;
create policy "artists view their own merch orders"
  on merch_orders for select
  using (artist_id in (select id from artists where user_id = auth.uid()));

drop policy if exists "fans view their own merch orders" on merch_orders;
create policy "fans view their own merch orders"
  on merch_orders for select
  using (fan_id = auth.uid());

-- merch-designs (public): print files. Printful must be able to fetch them
-- by URL, so the bucket is public. Same "<artist_id>/..." path rule as covers.
insert into storage.buckets (id, name, public)
values ('merch-designs', 'merch-designs', true)
on conflict (id) do update set public = excluded.public;

drop policy if exists "artists upload their own merch designs" on storage.objects;
create policy "artists upload their own merch designs"
  on storage.objects for insert
  with check (
    bucket_id = 'merch-designs'
    and (storage.foldername(name))[1] in (select id::text from artists where user_id = auth.uid())
  );

drop policy if exists "merch designs are publicly readable" on storage.objects;
create policy "merch designs are publicly readable"
  on storage.objects for select
  using (bucket_id = 'merch-designs');

-- ============================================================================
-- Fyby Connect: anyone with a Fyby account (artist or not) can list the
-- roles they offer (lib/connectRoles.ts) and be found from the "I'm looking
-- for a…" search at /connect. Requests between members land in /connect/me.
-- No money moves here yet; paid jobs come later.
-- ============================================================================
create table if not exists connect_profiles (
  user_id uuid primary key references profiles(id) on delete cascade,
  headline text,
  roles text[] not null default '{}',
  genres text[] not null default '{}',
  rate_text text,
  location text,
  remote boolean not null default true,
  sample_url text,
  available boolean not null default true,
  updated_at timestamptz not null default now()
);

create index if not exists connect_profiles_roles_idx on connect_profiles using gin (roles);

alter table connect_profiles enable row level security;

drop policy if exists "available connect profiles are public" on connect_profiles;
create policy "available connect profiles are public"
  on connect_profiles for select
  using (available = true or user_id = auth.uid());

drop policy if exists "users manage their own connect profile" on connect_profiles;
create policy "users manage their own connect profile"
  on connect_profiles for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create table if not exists connect_requests (
  id uuid primary key default gen_random_uuid(),
  from_user uuid not null references profiles(id) on delete cascade,
  to_user uuid not null references profiles(id) on delete cascade,
  role text not null,
  budget_text text,
  deadline date,
  message text not null,
  contact_email text not null,
  status text not null default 'new' check (status in ('new', 'accepted', 'declined', 'done')),
  created_at timestamptz not null default now(),
  check (from_user <> to_user)
);

create index if not exists connect_requests_to_idx on connect_requests (to_user, created_at desc);
create index if not exists connect_requests_from_idx on connect_requests (from_user, created_at desc);

alter table connect_requests enable row level security;

drop policy if exists "members send connect requests as themselves" on connect_requests;
create policy "members send connect requests as themselves"
  on connect_requests for insert
  with check (from_user = auth.uid());

drop policy if exists "both sides read their connect requests" on connect_requests;
create policy "both sides read their connect requests"
  on connect_requests for select
  using (from_user = auth.uid() or to_user = auth.uid());

drop policy if exists "recipients update connect request status" on connect_requests;
create policy "recipients update connect request status"
  on connect_requests for update
  using (to_user = auth.uid())
  with check (to_user = auth.uid());

-- ============================================================================
-- Phase 11, the Fyby Engine (first slice): what a member tells Fyby they're
-- into, plus their choices about personalization. Only the member can read
-- or change their own row. Recommendations also use purchases, follows and
-- Connect roles; see lib/engine.ts. birth_year: anyone under 18 is never
-- shown targeted ads (ads aren't built yet; the rule is set now).
-- ============================================================================
create table if not exists user_interests (
  user_id uuid primary key references profiles(id) on delete cascade,
  genres text[] not null default '{}',
  tags text[] not null default '{}',
  personalized boolean not null default true,
  birth_year integer check (birth_year between 1900 and 2100),
  updated_at timestamptz not null default now()
);

alter table user_interests enable row level security;

drop policy if exists "users manage their own interests" on user_interests;
create policy "users manage their own interests"
  on user_interests for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ============================================================================
-- Phase 11, the Fyby Engine: advertising. Brands buy sponsored cards aimed at
-- interest groups (genres, music-life tags, Connect roles). Fyby shows them
-- on its own pages using its own data; advertisers only ever see totals.
-- Rules (lib/ads.ts): no targeted ads for anyone under 18 or anyone who
-- turned personalization off; an audience smaller than 100 is never shown as
-- a number. 30% of the cost of an ad shown on an artist's page goes to that
-- artist (ad_events.artist_id, paid out from /admin/ads).
-- ============================================================================
create table if not exists ad_campaigns (
  id uuid primary key default gen_random_uuid(),
  advertiser_id uuid not null references profiles(id) on delete cascade,
  brand_name text not null,
  headline text not null,
  body text,
  click_url text not null,
  image_url text,
  target_genres text[] not null default '{}',
  target_tags text[] not null default '{}',
  target_roles text[] not null default '{}',
  budget_cents integer not null check (budget_cents >= 10000),
  cpm_cents integer not null check (cpm_cents > 0),
  max_impressions integer not null,
  impressions integer not null default 0,
  clicks integer not null default 0,
  status text not null default 'pending_payment' check (status in (
    'pending_payment', 'in_review', 'active', 'paused', 'rejected', 'completed', 'refunded'
  )),
  review_note text,
  stripe_session_id text unique,
  stripe_payment_intent_id text,
  created_at timestamptz not null default now(),
  approved_at timestamptz
);

create index if not exists ad_campaigns_status_idx on ad_campaigns (status);
create index if not exists ad_campaigns_advertiser_idx on ad_campaigns (advertiser_id);

alter table ad_campaigns enable row level security;

-- Advertisers see and create their own campaigns. Status, counts and
-- payment fields are changed only by the server (service role).
drop policy if exists "advertisers read their own campaigns" on ad_campaigns;
create policy "advertisers read their own campaigns"
  on ad_campaigns for select
  using (advertiser_id = auth.uid());

-- One row per sponsored-card view or click. Written only by the server.
create table if not exists ad_events (
  id bigint generated always as identity primary key,
  campaign_id uuid not null references ad_campaigns(id) on delete cascade,
  kind text not null check (kind in ('impression', 'click')),
  placement text not null,
  artist_id uuid references artists(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists ad_events_campaign_idx on ad_events (campaign_id, kind);
create index if not exists ad_events_artist_idx on ad_events (artist_id) where artist_id is not null;

alter table ad_events enable row level security;

-- Artists' 30% share of ads shown on their pages, paid by Stripe transfer.
create table if not exists ad_artist_payouts (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid not null references artists(id) on delete cascade,
  amount_cents integer not null check (amount_cents > 0),
  impressions_through bigint not null,
  stripe_transfer_id text,
  created_at timestamptz not null default now()
);

alter table ad_artist_payouts enable row level security;

drop policy if exists "artists read their own ad payouts" on ad_artist_payouts;
create policy "artists read their own ad payouts"
  on ad_artist_payouts for select
  using (artist_id in (select id from artists where user_id = auth.uid()));

-- ad-creatives (public): sponsored-card images, "<user id>/..." paths.
insert into storage.buckets (id, name, public)
values ('ad-creatives', 'ad-creatives', true)
on conflict (id) do update set public = excluded.public;

drop policy if exists "advertisers upload their own ad images" on storage.objects;
create policy "advertisers upload their own ad images"
  on storage.objects for insert
  with check (bucket_id = 'ad-creatives' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "ad images are publicly readable" on storage.objects;
create policy "ad images are publicly readable"
  on storage.objects for select
  using (bucket_id = 'ad-creatives');

-- Counts one view or click and returns the campaign to 'completed' once its
-- paid views are used up. Atomic, so two page loads can't overshoot.
create or replace function record_ad_event(p_campaign uuid, p_kind text, p_placement text, p_artist uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into ad_events (campaign_id, kind, placement, artist_id) values (p_campaign, p_kind, p_placement, p_artist);
  if p_kind = 'impression' then
    update ad_campaigns
      set impressions = impressions + 1,
          status = case when impressions + 1 >= max_impressions then 'completed' else status end
      where id = p_campaign;
  else
    update ad_campaigns set clicks = clicks + 1 where id = p_campaign;
  end if;
end;
$$;

revoke execute on function record_ad_event(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function record_ad_event(uuid, text, text, uuid) to service_role;

-- ============================================================================
-- Founding Artists: the first 100 artists to sign up get discounted plan
-- prices locked in for as long as they keep their account (lib/plans.ts,
-- FOUNDING). founding_number is their spot in line (1-100); null = not a
-- Founding Artist. Assigned automatically when the artist row is created,
-- so it can't be claimed or skipped from the app.
--
-- Existing artist rows (test accounts made before launch) are NOT given a
-- spot. To make someone a Founding Artist by hand, run as an admin in the
-- SQL editor:  select claim_founding_spot('<artist id>');
-- ============================================================================
alter table artists add column if not exists founding_number integer unique
  check (founding_number between 1 and 500);
alter table artists add column if not exists founding_claimed_at timestamptz;

create or replace function claim_founding_spot(p_artist uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  existing integer;
  taken integer;
begin
  select founding_number into existing from artists where id = p_artist;
  if existing is not null then return existing; end if;

  -- Serializes claims so two signups at the same instant can't take the
  -- same number or push past the cap (100; raise here, in
  -- founding_spots_left and in lib/plans.ts together -- the check
  -- constraint above already allows up to 500).
  perform pg_advisory_xact_lock(hashtext('fyby_founding_spots'));
  select count(*) into taken from artists where founding_number is not null;
  if taken >= 100 then return null; end if;

  update artists
     set founding_number = taken + 1, founding_claimed_at = now()
   where id = p_artist and founding_number is null;
  return taken + 1;
end;
$$;

revoke execute on function claim_founding_spot(uuid) from public, anon, authenticated;
grant execute on function claim_founding_spot(uuid) to service_role;

create or replace function assign_founding_spot()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform claim_founding_spot(new.id);
  return new;
end;
$$;

-- Trigger-only: never callable through the API (/rest/v1/rpc). Triggers still
-- fire normally; EXECUTE is only checked when the trigger is created.
revoke execute on function assign_founding_spot() from public, anon, authenticated;

drop trigger if exists on_artist_created_assign_founding on artists;
create trigger on_artist_created_assign_founding
  after insert on artists
  for each row execute function assign_founding_spot();

-- How many Founding spots are left, readable by anyone (the signup page and
-- plans page show the countdown) without exposing who holds them.
create or replace function founding_spots_left()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select greatest(0, 100 - count(*))::integer from artists where founding_number is not null;
$$;

grant execute on function founding_spots_left() to anon, authenticated;

-- Billing columns can only be changed by the server (Stripe webhooks and
-- admin tools run as service_role). Before this, the "users can update their
-- own artist row" policy let a logged-in artist set their own plan to 'pro'
-- -- a 5% cut without paying -- straight through the Supabase API. Any
-- change to these columns from a user session is silently kept at the old
-- value; every other column (bio, links, visibility...) still updates.
create or replace function protect_artist_billing_columns()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- pg_trigger_depth() > 1 means this write came from another trigger or
  -- function (claim_founding_spot running after signup), which is trusted.
  if coalesce(auth.role(), '') in ('authenticated', 'anon') and pg_trigger_depth() <= 1 then
    if tg_op = 'INSERT' then
      new.plan := 'free';
      new.plan_updated_at := null;
      new.plan_subscription_id := null;
      new.founding_number := null;
      new.founding_claimed_at := null;
    else
      new.plan := old.plan;
      new.plan_updated_at := old.plan_updated_at;
      new.plan_subscription_id := old.plan_subscription_id;
      new.founding_number := old.founding_number;
      new.founding_claimed_at := old.founding_claimed_at;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists protect_artist_billing on artists;
create trigger protect_artist_billing
  before insert or update on artists
  for each row execute function protect_artist_billing_columns();

-- ============================================================================
-- Get it on Vinyl: a per-track link to the artist's on-demand pressing
-- (elasticStage or similar). Fyby only links out; the fan buys the record
-- on that service's page. Set from the catalog (app/actions/vinyl.ts);
-- validated as an https URL there and again here.
-- ============================================================================
alter table tracks add column if not exists vinyl_url text
  check (vinyl_url is null or (vinyl_url ~ '^https://' and length(vinyl_url) <= 500));

-- ============================================================================
-- Artists removing their own songs (app/actions/tracks.ts removeTrack).
-- A song nobody has bought is deleted outright. A song with sales can't be:
-- deleting a track cascades to its purchases, which would wipe buyers'
-- libraries and the payout history. So a sold song is taken down the same
-- way an admin freeze works (frozen = true hides it everywhere and blocks
-- new sales; buyers keep it), with frozen_reason set to the marker
-- '__removed_by_artist__' (lib/trackRemoval.ts) so the artist can restore
-- it. An admin freeze uses a real reason, and only an admin can lift that.
--
-- These two triggers make that hold even outside the app:
--   1. frozen / frozen_reason / frozen_at can only be changed by the server
--      (admin tools and removeTrack/restoreTrack run as service_role). Before
--      this, an artist could un-freeze an admin-frozen track straight
--      through the Supabase API. A change from a user session is kept at the
--      old value; every other column still updates.
--   2. A song with sales can't be deleted from a user session.
-- ============================================================================
create or replace function protect_track_moderation_columns()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.frozen := false;
      new.frozen_reason := null;
      new.frozen_at := null;
    else
      new.frozen := old.frozen;
      new.frozen_reason := old.frozen_reason;
      new.frozen_at := old.frozen_at;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists protect_track_moderation on tracks;
create trigger protect_track_moderation
  before insert or update on tracks
  for each row execute function protect_track_moderation_columns();

create or replace function block_deleting_sold_tracks()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') in ('authenticated', 'anon')
     and exists (select 1 from purchases where track_id = old.id) then
    raise exception 'This song has sales, so it can''t be deleted. Remove it from your catalog instead.';
  end if;
  return old;
end;
$$;

drop trigger if exists block_deleting_sold_tracks on tracks;
create trigger block_deleting_sold_tracks
  before delete on tracks
  for each row execute function block_deleting_sold_tracks();

-- ============================================================================
-- Back office team (app/admin, lib/admin.ts). Anyone listed here can sign in
-- at /admin/login. 'owner' can also add/remove admins; 'moderator' can do
-- everything else. Server-only: RLS on with no policies, so only the service
-- role reads these. lib/admin.ts also hard-codes the founder's email as an
-- owner so he can never lock himself out.
-- ============================================================================
create table if not exists admin_users (
  email text primary key check (email = lower(email)),
  role text not null default 'moderator' check (role in ('owner', 'moderator')),
  added_by text,
  created_at timestamptz not null default now()
);
alter table admin_users enable row level security;

insert into admin_users (email, role, added_by)
values ('atonemusiq@gmail.com', 'owner', 'setup')
on conflict (email) do update set role = 'owner';

-- Who did what in the back office (freezes, approvals, team changes).
create table if not exists admin_log (
  id bigint generated always as identity primary key,
  actor_email text not null,
  action text not null,
  detail text,
  created_at timestamptz not null default now()
);
alter table admin_log enable row level security;
create index if not exists admin_log_created_at_idx on admin_log (created_at desc);

revoke all on admin_users, admin_log from anon, authenticated;

-- Mailing list: new-release emails. Artists choose (on by default) whether
-- their mailing list gets an email whenever they release a song
-- (app/actions/upload.ts -> lib/email.ts sendNewReleaseEmails). Every fan
-- row carries its own unsubscribe link token (app/unsubscribe/[token]).
alter table artists add column if not exists notify_fans_on_release boolean not null default true;
alter table artist_fans add column if not exists unsubscribe_token uuid not null default gen_random_uuid();
alter table artist_fans add column if not exists unsubscribed_at timestamptz;
create unique index if not exists artist_fans_unsubscribe_token_key on artist_fans (unsubscribe_token);

-- ============================================================================
-- Homepage sales counter (app/SalesCounter.tsx): total songs sold on Fyby.
-- One completed purchase row = one song (album purchases record a row per
-- track). Public, but returns only the number.
-- ============================================================================
create or replace function public.songs_sold_count()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer from purchases where status = 'complete';
$$;

revoke execute on function public.songs_sold_count() from public;
grant execute on function public.songs_sold_count() to anon, authenticated;

-- ============================================================================
-- Homepage upload counter (app/SalesCounter.tsx, under the sales badge):
-- how many songs are live on Fyby and how many artists uploaded them. Uses
-- the same rules as the storefront (app/page.tsx): the artist's page is
-- active and the track isn't frozen/removed. Public, but returns only totals.
-- ============================================================================
create or replace function public.songs_uploaded_stats()
returns json
language sql
stable
security definer
set search_path = public
as $$
  select json_build_object(
    'songs', count(*)::integer,
    'artists', count(distinct t.artist_id)::integer
  )
  from tracks t
  join artists a on a.id = t.artist_id
  where a.is_active = true
    and t.frozen = false;
$$;

revoke execute on function public.songs_uploaded_stats() from public;
grant execute on function public.songs_uploaded_stats() to anon, authenticated;
