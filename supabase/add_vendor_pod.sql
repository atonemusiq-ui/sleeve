-- Vendor print-on-demand: a vendor lists a Printful blank (tee/hoodie/etc)
-- with their own design. Fyby auto-fulfills via Printful, exactly like the
-- artist Merch Booth. POD items keep kind='product' (they ship) with is_pod
-- set; the generated mockup is stored as the product's photo (image_urls),
-- so every existing vendor display shows it with no change.
alter table public.vendor_products
  add column if not exists is_pod boolean not null default false,
  add column if not exists pod_product_key text,   -- merch catalog key: tee/hoodie/hat/tote/mug
  add column if not exists pod_color text,
  add column if not exists design_url text;         -- print file in vendor-images bucket

-- Orders carry the Printful variant + cost so fulfillment and refunds work.
alter table public.vendor_orders
  add column if not exists is_pod boolean not null default false,
  add column if not exists pod_variant_id integer,
  add column if not exists unit_cost_cents integer,
  add column if not exists printful_order_id text,
  add column if not exists tracking_url text,
  add column if not exists carrier text;

-- POD orders move through Printful fulfillment states, like merch_orders.
alter table public.vendor_orders drop constraint if exists vendor_orders_status_check;
alter table public.vendor_orders add constraint vendor_orders_status_check
  check (status in ('paid','fulfilled','refunded','sent_to_printer','test_mode','print_failed','shipped','disputed'));
