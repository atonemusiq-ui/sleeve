-- Request-then-pay booking for vendor services.
-- A fan requests a service (date/time/location/notes + contact) with NO
-- payment. The vendor accepts (optionally adjusting the price and pinning a
-- confirmed date) or declines in the Vendor portal. On accept, the fan gets
-- a secure pay link; only after they pay is the booking confirmed and the
-- vendor paid. All writes go through the service-role client (server
-- actions / the Stripe webhook), so only a SELECT policy is needed.
create table if not exists public.vendor_bookings (
  id uuid primary key default gen_random_uuid(),
  product_id uuid references public.vendor_products(id) on delete set null,
  vendor_id uuid not null references public.vendors(id) on delete cascade,
  buyer_id uuid references public.profiles(id) on delete set null,
  buyer_email text not null,
  buyer_phone text,
  product_title text not null,
  listed_price_cents integer not null,          -- price when the fan requested
  final_price_cents integer,                    -- vendor can adjust on accept
  requested_date date,
  requested_time text,
  location text,
  notes text,
  vendor_message text,                          -- vendor's note on accept/decline
  pay_token text unique,                        -- secure token for the fan's pay link
  status text not null default 'requested'
    check (status in ('requested','accepted','paid','declined','expired','canceled','fulfilled')),
  platform_fee_cents integer,
  vendor_payout_cents integer,
  stripe_session_id text unique,
  stripe_payment_intent_id text,
  stripe_transfer_id text,
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  paid_at timestamptz
);

create index if not exists vendor_bookings_vendor_idx on public.vendor_bookings (vendor_id);
create index if not exists vendor_bookings_token_idx on public.vendor_bookings (pay_token);

alter table public.vendor_bookings enable row level security;

drop policy if exists "vendors and buyers see their bookings" on public.vendor_bookings;
create policy "vendors and buyers see their bookings" on public.vendor_bookings for select
  using (
    buyer_id = auth.uid()
    or vendor_id in (select id from public.vendors where user_id = auth.uid())
  );
