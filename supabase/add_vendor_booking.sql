-- Date-based booking for vendor services.
-- A fan booking a service picks a requested date (and optional time), says
-- where it's for, and can leave notes. These ride through Stripe Checkout
-- metadata (app/actions/vendors.ts) and land on the order row
-- (lib/vendorOrders.ts), then show in the Vendor portal (app/vendor).
alter table public.vendor_orders
  add column if not exists booking_date date,
  add column if not exists booking_time text,
  add column if not exists booking_location text,
  add column if not exists booking_notes text;
