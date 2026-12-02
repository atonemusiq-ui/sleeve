-- Dec 2 2026: pieces of schema.sql that were never applied to production.
-- Without them every gift purchase failed to record, and every Super Fan
-- renewal failed to record or pay the artist. Additive only; re-runnable.
alter table gifts add column if not exists platform_fee_cents integer;
alter table gifts add column if not exists artist_payout_cents integer;
alter table gifts add column if not exists stripe_transfer_id text;
alter table gifts add column if not exists refunded_at timestamptz;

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
