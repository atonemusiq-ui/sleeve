-- NOT IN USE. This offer was replaced by the Free / Vendor Pro plans
-- (lib/plans.ts VENDOR_PLANS). The one vendor who claimed a spot is simply on Free now. The columns and
-- functions exist on the live database but nothing in the app reads them.
-- ============================================================================
-- Founding Vendors: the first 100 vendors sell free until their first sale.
--
--   founding_number   claimed with "Start free" in the Vendor portal (1 tap,
--                     no card). Puts them live like a paid plan.
--   free_ends_at      null until their first paid sale, then 14 days later
--                     (lib/vendorFounding.ts). Past that date without a
--                     Vendor Pro subscription, the storefront is paused.
--
-- Nobody is charged automatically: they enter a card themselves in Stripe
-- Checkout. Safe to re-run.
-- ============================================================================

alter table vendors add column if not exists founding_number integer unique;
alter table vendors add column if not exists founding_claimed_at timestamptz;
alter table vendors add column if not exists free_ends_at timestamptz;

-- Hand out a free spot. Returns the number, or null if they don't qualify or
-- the 100 are gone (keep the cap in step with VENDOR_FOUNDING in lib/plans.ts
-- and vendor_founding_spots_left below).
create or replace function claim_vendor_founding_spot(p_vendor uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v vendors%rowtype;
  next_number integer;
begin
  -- One claim at a time, so two taps at once can't go past the cap.
  perform pg_advisory_xact_lock(hashtext('fyby_vendor_founding_spots'));

  select * into v from vendors where id = p_vendor for update;
  if not found then return null; end if;
  if v.founding_number is not null then return v.founding_number; end if;

  -- Only for vendors who haven't started: never paid, never sold.
  if v.plan_status <> 'inactive' or v.plan_subscription_id is not null then return null; end if;
  if exists (select 1 from vendor_orders where vendor_id = p_vendor)
     or exists (select 1 from vendor_bookings where vendor_id = p_vendor and paid_at is not null) then
    return null;
  end if;

  if (select count(*) from vendors where founding_number is not null) >= 100 then return null; end if;
  select coalesce(max(founding_number), 0) + 1 into next_number from vendors;

  update vendors
     set founding_number = next_number, founding_claimed_at = now(), plan_status = 'active'
   where id = p_vendor;
  return next_number;
end;
$$;

revoke execute on function claim_vendor_founding_spot(uuid) from public, anon, authenticated;
grant execute on function claim_vendor_founding_spot(uuid) to service_role;

create or replace function vendor_founding_spots_left()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select greatest(0, 100 - count(*))::integer from vendors where founding_number is not null;
$$;

grant execute on function vendor_founding_spots_left() to anon, authenticated, service_role;
