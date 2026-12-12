-- "Soul Made" (no AI) label: an artist's opt-in promise that a track was
-- made with no AI at all (see lib/soulMade.ts). Re-runnable.
--
-- Only a track whose ai_disclosure is 'human' can carry it.
alter table public.tracks add column if not exists no_ai boolean not null default false;

alter table public.tracks drop constraint if exists tracks_no_ai_human_only;
alter table public.tracks add constraint tracks_no_ai_human_only
  check (not no_ai or ai_disclosure = 'human');

-- tracks SELECT is granted per column (see security_hide_track_columns.sql),
-- so the storefront can only read the new column once it's granted.
grant select (no_ai) on public.tracks to anon, authenticated;
