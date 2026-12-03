-- Realistic product mockups (Printful Mockup Generator). A photorealistic
-- image of the artist's/vendor's design on the real product replaces the
-- flat SVG drawing. Printful's mockup URLs are temporary, so we re-host the
-- image in our own public bucket and store that permanent URL here.
alter table public.merch_products add column if not exists mockup_url text;

-- Permanent home for generated mockups. Written by the service-role client
-- (server actions), read publicly.
insert into storage.buckets (id, name, public)
values ('merch-mockups', 'merch-mockups', true)
on conflict (id) do nothing;
