-- Dec 2 2026: Fyby Brand Ambassador flag. Shows a gold badge + ring/star on
-- the artist page (app/artists/[id]/page.tsx). Additive, re-runnable.
alter table public.artists add column if not exists is_brand_ambassador boolean not null default false;
