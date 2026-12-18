"use server";

import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { stripe } from "@/lib/stripe/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { siteOrigin } from "@/lib/siteUrl";
import { isUuid } from "@/lib/uuid";
import { VENDOR_PLAN } from "@/lib/plans";
import {
  MAX_VENDOR_PHOTOS,
  MAX_VENDOR_QUANTITY,
  VENDOR_BUYER_NOTE,
  VENDOR_RATE_PERCENT,
  isVendorCategory,
  vendorSplit,
  vendorPodSplit,
  vendorPodMinPriceCents,
} from "@/lib/vendors";
import {
  MERCH_CATALOG,
  baseCostCents,
  findVariant,
  isMerchProductKey,
  variantPriceCents,
  shippingCents as merchShippingCents,
} from "@/lib/merchCatalog";
import { buildAndStoreMockup } from "@/lib/mockups";
import { newPayToken } from "@/lib/vendorBookings";
import { pauseExpiredFoundingVendors } from "@/lib/vendorFounding";
import { createNotification } from "@/lib/notifications";
import { sendVendorBookingRequestEmail, sendBookingDecisionEmail } from "@/lib/email";

// Fyby Vendors (lib/vendors.ts). Vendor tables only have read policies
// (supabase/vendors.sql), so every write here checks ownership against the
// signed-in user first and then writes with the service-role client.

export type VendorActionResult = { error?: string; success?: boolean; id?: string };

async function ownVendor() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false as const, error: "Please log in to your vendor account." };

  const admin = createServiceRoleClient();
  const { data: vendor } = await admin
    .from("vendors")
    .select("id, user_id, plan_status, plan_subscription_id, founding_number, stripe_account_id, business_name")
    .eq("user_id", user.id)
    .maybeSingle();
  if (!vendor) return { ok: false as const, error: "No vendor account found for your login." };
  return { ok: true as const, user, vendor, admin };
}

function cleanUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function dollarsToCents(raw: FormDataEntryValue | null): number | null {
  const n = Number(String(raw ?? "").replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

// Images are uploaded straight from the browser to the public
// "vendor-images" bucket under "<vendor_id>/..."; only accept URLs that
// point there, inside this vendor's own folder.
function ownImageUrls(raw: string[], vendorId: string): string[] {
  const prefix = `/storage/v1/object/public/vendor-images/${vendorId}/`;
  return raw
    .map((u) => u.trim())
    .filter((u) => {
      try {
        return new URL(u).pathname.startsWith(prefix);
      } catch {
        return false;
      }
    })
    .slice(0, MAX_VENDOR_PHOTOS);
}

export async function updateVendorProfile(formData: FormData): Promise<VendorActionResult> {
  const owned = await ownVendor();
  if (!owned.ok) return { error: owned.error };
  const { vendor, admin } = owned;

  const businessName = String(formData.get("businessName") ?? "").trim();
  if (!businessName) return { error: "Please enter your business name." };
  if (businessName.length > 80) return { error: "Business name must be 80 characters or fewer." };

  const websiteRaw = String(formData.get("websiteUrl") ?? "");
  const websiteUrl = cleanUrl(websiteRaw);
  if (websiteRaw.trim() && !websiteUrl) return { error: "That website link doesn't look right." };

  const categories = formData.getAll("categories").map(String).filter(isVendorCategory);
  if (categories.length === 0) return { error: "Check at least one thing you do." };

  const logoUrls = ownImageUrls([String(formData.get("logoUrl") ?? "")], vendor.id);

  const { error } = await admin
    .from("vendors")
    .update({
      business_name: businessName,
      tagline: String(formData.get("tagline") ?? "").trim().slice(0, 120) || null,
      bio: String(formData.get("bio") ?? "").trim().slice(0, 2000) || null,
      city: String(formData.get("city") ?? "").trim().slice(0, 80) || null,
      website_url: websiteUrl,
      categories,
      ...(logoUrls[0] ? { logo_url: logoUrls[0] } : {}),
    })
    .eq("id", vendor.id);
  if (error) return { error: error.message };

  revalidatePath("/vendor");
  revalidatePath("/vendors");
  return { success: true };
}

export async function saveVendorProduct(formData: FormData): Promise<VendorActionResult> {
  const owned = await ownVendor();
  if (!owned.ok) return { error: owned.error };
  const { vendor, admin } = owned;

  // Print-on-demand item: a Printful blank + the vendor's design. Fyby
  // auto-fulfills (lib/vendorOrders.ts). Handled on its own path because it
  // carries a blank/color/design and a generated mockup instead of photos.
  if (formData.get("isPod") === "true") {
    return saveVendorPodProduct(formData, vendor, admin);
  }

  const productId = formData.get("productId");
  const title = String(formData.get("title") ?? "").trim();
  if (!title) return { error: "Give your product or service a name." };
  if (title.length > 100) return { error: "Name must be 100 characters or fewer." };

  const kind = formData.get("kind") === "service" ? "service" : "product";
  const priceCents = dollarsToCents(formData.get("price"));
  if (priceCents === null || priceCents < 100) return { error: "Price must be at least $1.00." };
  if (priceCents > 10_000_00) return { error: "Price can't be more than $10,000." };

  const shippingCents = kind === "service" ? 0 : dollarsToCents(formData.get("shipping")) ?? 0;
  if (shippingCents > 500_00) return { error: "Shipping can't be more than $500 per item." };

  const imageUrls = ownImageUrls(formData.getAll("imageUrls").map(String), vendor.id);
  if (imageUrls.length === 0) return { error: "Add at least one photo." };

  const row = {
    vendor_id: vendor.id,
    title,
    description: String(formData.get("description") ?? "").trim().slice(0, 2000) || null,
    kind,
    price_cents: priceCents,
    shipping_cents: shippingCents,
    image_urls: imageUrls,
  };

  if (isUuid(productId)) {
    const { error } = await admin.from("vendor_products").update(row).eq("id", productId).eq("vendor_id", vendor.id);
    if (error) return { error: error.message };
    revalidatePath("/vendor");
    return { success: true, id: productId };
  }

  const { data, error } = await admin.from("vendor_products").insert(row).select("id").single();
  if (error) return { error: error.message };
  revalidatePath("/vendor");
  revalidatePath(`/vendors/${vendor.id}`);
  return { success: true, id: data.id };
}

// Print-on-demand product: validate the chosen Printful blank + the vendor's
// design, save it, then generate a photorealistic mockup and store it as the
// product photo (image_urls) so every vendor display shows it unchanged.
async function saveVendorPodProduct(formData: FormData, vendor: any, admin: any): Promise<VendorActionResult> {
  const productId = formData.get("productId");
  const title = String(formData.get("title") ?? "").trim();
  if (!title) return { error: "Give your product a name." };
  if (title.length > 100) return { error: "Name must be 100 characters or fewer." };

  const key = String(formData.get("podProductKey") ?? "");
  if (!isMerchProductKey(key)) return { error: "Pick a product to print on." };
  const color = String(formData.get("podColor") ?? "");
  if (!MERCH_CATALOG[key].colors[color]) return { error: "Pick a color." };

  // The design file was uploaded to the vendor's own folder of vendor-images.
  const designUrl = ownImageUrls([String(formData.get("designUrl") ?? "")], vendor.id)[0];
  if (!designUrl) return { error: "Upload your design file first." };

  const priceCents = dollarsToCents(formData.get("price"));
  const minimum = vendorPodMinPriceCents(baseCostCents(key, color));
  if (priceCents === null) return { error: "Enter a price." };
  if (priceCents < minimum) {
    return { error: `The lowest price for this item is $${(minimum / 100).toFixed(2)}, so you make at least $5 on each one.` };
  }
  if (priceCents > 10_000_00) return { error: "Price can't be more than $10,000." };

  const row = {
    vendor_id: vendor.id,
    title,
    description: String(formData.get("description") ?? "").trim().slice(0, 2000) || null,
    kind: "product",
    is_pod: true,
    pod_product_key: key,
    pod_color: color,
    design_url: designUrl,
    price_cents: priceCents,
    shipping_cents: 0, // Printful's shipping is added at checkout
  };

  let id: string;
  if (isUuid(productId)) {
    const { error } = await admin.from("vendor_products").update(row).eq("id", productId).eq("vendor_id", vendor.id);
    if (error) return { error: error.message };
    id = productId as string;
  } else {
    const { data, error } = await admin.from("vendor_products").insert(row).select("id").single();
    if (error) return { error: error.message };
    id = data.id;
  }

  // Photorealistic mockup → stored as the product photo (best-effort).
  try {
    const mockupUrl = await buildAndStoreMockup({
      admin,
      productKey: key,
      color,
      designUrl,
      storageKey: `${vendor.id}/pod-${id}`,
      bucket: "vendor-images",
    });
    await admin
      .from("vendor_products")
      .update({ image_urls: mockupUrl ? [mockupUrl] : [] })
      .eq("id", id);
  } catch (err: any) {
    console.error("Vendor POD mockup step failed (product still saved):", err?.message);
  }

  revalidatePath("/vendor");
  revalidatePath(`/vendors/${vendor.id}`);
  return { success: true, id };
}

export async function setVendorProductActive(formData: FormData): Promise<VendorActionResult> {
  const owned = await ownVendor();
  if (!owned.ok) return { error: owned.error };
  const productId = formData.get("productId");
  if (!isUuid(productId)) return { error: "Unknown product." };
  const { error } = await owned.admin
    .from("vendor_products")
    .update({ active: formData.get("active") === "true" })
    .eq("id", productId)
    .eq("vendor_id", owned.vendor.id);
  if (error) return { error: error.message };
  revalidatePath("/vendor");
  return { success: true };
}

export async function deleteVendorProduct(formData: FormData): Promise<VendorActionResult> {
  const owned = await ownVendor();
  if (!owned.ok) return { error: owned.error };
  const productId = formData.get("productId");
  if (!isUuid(productId)) return { error: "Unknown product." };
  const { error } = await owned.admin
    .from("vendor_products")
    .delete()
    .eq("id", productId)
    .eq("vendor_id", owned.vendor.id);
  if (error) return { error: error.message };
  revalidatePath("/vendor");
  return { success: true };
}

export async function markVendorOrderFulfilled(formData: FormData): Promise<VendorActionResult> {
  const owned = await ownVendor();
  if (!owned.ok) return { error: owned.error };
  const orderId = formData.get("orderId");
  if (!isUuid(orderId)) return { error: "Unknown order." };
  const { error } = await owned.admin
    .from("vendor_orders")
    .update({ status: "fulfilled" })
    .eq("id", orderId)
    .eq("vendor_id", owned.vendor.id)
    .eq("status", "paid");
  if (error) return { error: error.message };
  revalidatePath("/vendor");
  return { success: true };
}

// The required Vendor Pro plan. The vendor goes live once Stripe confirms
// the subscription (app/api/webhooks/stripe-subscriptions/route.ts).
// "Start free" in the Vendor portal: one of the first 100 Founding Vendor
// spots. The database function checks they qualify and that spots are left.
export async function claimFreeVendorSpot() {
  const owned = await ownVendor();
  if (!owned.ok) {
    redirect(`/login?next=${encodeURIComponent("/vendor")}&error=${encodeURIComponent(owned.error)}`);
  }
  const { data: number, error } = await owned.admin.rpc("claim_vendor_founding_spot", { p_vendor: owned.vendor.id });
  if (error) console.error("[vendor founding] claim failed", { vendorId: owned.vendor.id, message: error.message });
  revalidatePath("/vendor");
  revalidatePath("/vendors");
  redirect(typeof number === "number" ? "/vendor?plan=free" : "/vendor?plan=unavailable");
}

export async function startVendorPlanCheckout() {
  const owned = await ownVendor();
  if (!owned.ok) {
    redirect(`/login?next=${encodeURIComponent("/vendor")}&error=${encodeURIComponent(owned.error)}`);
  }
  const { vendor, user } = owned;
  // Founding Vendors are "active" without a subscription (free until their
  // first sale); they can start the plan. Anyone else active already has it.
  const onFreeOffer = vendor.founding_number !== null && !vendor.plan_subscription_id;
  if (vendor.plan_status === "active" && !onFreeOffer) redirect("/vendor");

  const siteUrl = siteOrigin();
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    billing_address_collection: "required",
    customer_email: user.email ?? undefined,
    line_items: [
      {
        price_data: {
          currency: "usd",
          unit_amount: VENDOR_PLAN.priceCents,
          recurring: { interval: "month" },
          product_data: {
            name: `Fyby ${VENDOR_PLAN.label}`,
            description: `List your products and services on Fyby. ${VENDOR_RATE_PERCENT}% per sale. ${VENDOR_BUYER_NOTE}`,
          },
        },
        quantity: 1,
      },
    ],
    success_url: `${siteUrl}/vendor?plan=success`,
    cancel_url: `${siteUrl}/vendor`,
    subscription_data: { metadata: { type: "vendor_plan_subscription", vendor_id: vendor.id } },
    metadata: { type: "vendor_plan_subscription", vendor_id: vendor.id },
  });

  if (!session.url) throw new Error("Stripe did not return a checkout URL.");
  redirect(session.url);
}

export async function cancelVendorPlan(): Promise<VendorActionResult> {
  const owned = await ownVendor();
  if (!owned.ok) return { error: owned.error };
  const subscriptionId = owned.vendor.plan_subscription_id;
  if (!subscriptionId) return { error: "You don't have an active plan." };
  try {
    await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true });
  } catch (err: any) {
    return { error: err.message ?? "Couldn't cancel the plan." };
  }
  return { success: true };
}

// The Buy / Book button on a vendor's page. No Fyby account needed (like
// merch): Stripe collects the email, and the shipping address for a
// product. Shipping and sales tax go on top of the price for the buyer.
export async function startVendorCheckout(formData: FormData) {
  const productId = formData.get("productId");
  const quantity = Math.floor(Number(formData.get("quantity") ?? 1));
  if (!isUuid(productId)) throw new Error("Unknown product.");
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_VENDOR_QUANTITY) {
    throw new Error(`Choose a quantity from 1 to ${MAX_VENDOR_QUANTITY}.`);
  }

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  await pauseExpiredFoundingVendors();
  const admin = createServiceRoleClient();
  const { data: product } = await admin
    .from("vendor_products")
    .select(
      "id, title, kind, price_cents, shipping_cents, image_urls, active, frozen, is_pod, pod_product_key, pod_color, design_url, vendor_id, vendors ( id, user_id, business_name, stripe_account_id, plan_status, is_active )"
    )
    .eq("id", productId)
    .maybeSingle();

  const vendor: any = Array.isArray((product as any)?.vendors) ? (product as any).vendors[0] : (product as any)?.vendors;
  if (!product || !product.active || product.frozen || !vendor) {
    throw new Error("This item isn't available right now.");
  }
  if (vendor.plan_status !== "active" || !vendor.is_active || !vendor.stripe_account_id) {
    throw new Error("This vendor isn't taking orders right now.");
  }
  if (vendor.user_id && user?.id === vendor.user_id) {
    throw new Error("You can't buy your own listing.");
  }

  // Services aren't bought outright — they're requested first, then paid once
  // the vendor accepts (requestVendorBooking / startBookingPayment below).
  if (product.kind === "service") {
    throw new Error("This is a booked service — request it from the vendor's page instead.");
  }

  // Print-on-demand: the fan picks a size (Printful variant). Pricing and
  // shipping come from the Printful catalog; Fyby fulfills via Printful and
  // pays the vendor their margin (lib/vendorOrders.ts handleVendorCheckout).
  if ((product as any).is_pod) {
    const key = (product as any).pod_product_key;
    const color = (product as any).pod_color;
    const variantId = Math.floor(Number(formData.get("variantId")));
    if (!isMerchProductKey(key) || !color) throw new Error("This item isn't available right now.");
    const variant = findVariant(key, color, variantId);
    if (!variant) throw new Error("Pick a size.");
    if (!(product as any).design_url) throw new Error("This item isn't available right now.");

    const podQty = quantity;
    const unitRetailCents = variantPriceCents(product.price_cents, key, color, variant);
    const shipCents = merchShippingCents(key, podQty);
    const podSplit = vendorPodSplit(unitRetailCents, variant.costCents, podQty);
    const siteUrlPod = siteOrigin();

    const podSession = await stripe.checkout.sessions.create({
      mode: "payment",
      automatic_tax: { enabled: process.env.STRIPE_TAX_ENABLED === "true" },
      phone_number_collection: { enabled: true },
      shipping_address_collection: { allowed_countries: ["US" as const] },
      shipping_options: [
        {
          shipping_rate_data: {
            type: "fixed_amount" as const,
            display_name: "Printed & shipped by Fyby's print partner",
            fixed_amount: { amount: shipCents, currency: "usd" },
            tax_behavior: "exclusive" as const,
          },
        },
      ],
      line_items: [
        {
          price_data: {
            currency: "usd",
            unit_amount: unitRetailCents,
            tax_behavior: "exclusive",
            product_data: {
              name: `${product.title} — ${variant.size}`,
              description: `By ${vendor.business_name || "a Fyby vendor"}. Made to order. ${VENDOR_BUYER_NOTE}`,
              ...(product.image_urls?.[0] ? { images: [product.image_urls[0]] } : {}),
            },
          },
          quantity: podQty,
        },
      ],
      success_url: `${siteUrlPod}/vendors/order-success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${siteUrlPod}/vendors/${vendor.id}`,
      metadata: {
        type: "vendor_order",
        is_pod: "true",
        product_id: product.id,
        vendor_id: vendor.id,
        pod_variant_id: String(variant.id),
        quantity: String(podQty),
        unit_price_cents: String(unitRetailCents),
        unit_cost_cents: String(variant.costCents),
        shipping_cents: String(shipCents),
        platform_fee_cents: String(podSplit.platformFeeCents),
        vendor_payout_cents: String(podSplit.vendorPayoutCents),
        ...(user ? { buyer_id: user.id } : {}),
      },
    });

    if (!podSession.url) throw new Error("Stripe did not return a checkout URL.");
    redirect(podSession.url);
  }

  const qty = quantity;
  const split = vendorSplit(product.price_cents, qty, product.shipping_cents);
  const siteUrl = siteOrigin();

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    // Sales tax is added on top for the buyer once Stripe Tax is set up on
    // the Fyby Stripe account (tax origin address + registrations); until
    // then STRIPE_TAX_ENABLED stays unset so checkout doesn't fail.
    automatic_tax: { enabled: process.env.STRIPE_TAX_ENABLED === "true" },
    phone_number_collection: { enabled: true },
    shipping_address_collection: { allowed_countries: ["US" as const] },
    shipping_options: [
      {
        shipping_rate_data: {
          type: "fixed_amount" as const,
          display_name: `Shipping from ${vendor.business_name || "the vendor"}`,
          fixed_amount: { amount: split.shippingCents, currency: "usd" },
          tax_behavior: "exclusive" as const,
        },
      },
    ],
    line_items: [
      {
        price_data: {
          currency: "usd",
          unit_amount: product.price_cents,
          tax_behavior: "exclusive",
          product_data: {
            name: product.title,
            description: `Sold by ${vendor.business_name || "a Fyby vendor"}. ${VENDOR_BUYER_NOTE}`,
            ...(product.image_urls?.[0] ? { images: [product.image_urls[0]] } : {}),
          },
        },
        quantity: qty,
      },
    ],
    success_url: `${siteUrl}/vendors/order-success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl}/vendors/${vendor.id}`,
    metadata: {
      type: "vendor_order",
      product_id: product.id,
      vendor_id: vendor.id,
      quantity: String(qty),
      unit_price_cents: String(product.price_cents),
      shipping_cents: String(split.shippingCents),
      platform_fee_cents: String(split.platformFeeCents),
      vendor_payout_cents: String(split.vendorPayoutCents),
      ...(user ? { buyer_id: user.id } : {}),
    },
  });

  if (!session.url) throw new Error("Stripe did not return a checkout URL.");
  redirect(session.url);
}

// ---- Request-then-pay bookings for services (lib/vendorBookings.ts) ----
// A fan requests a service (no payment); the vendor accepts (fan then pays
// via a secure link) or declines. Nobody is charged until accept + pay.

// Public: a fan sends a booking request from a service listing. No payment.
export async function requestVendorBooking(formData: FormData) {
  const productId = formData.get("productId");
  if (!isUuid(productId)) throw new Error("Unknown service.");

  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Enter a valid email so the vendor can reach you.");
  const phone = String(formData.get("phone") ?? "").trim().slice(0, 40) || null;

  const dateRaw = String(formData.get("bookingDate") ?? "").trim();
  let requestedDate: string | null = null;
  if (dateRaw) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) throw new Error("That date doesn't look right.");
    const today = new Date();
    const todayIso = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    if (dateRaw < todayIso) throw new Error("Please pick a date that isn't in the past.");
    requestedDate = dateRaw;
  }
  const requestedTime = String(formData.get("bookingTime") ?? "").trim().slice(0, 60) || null;
  const location = String(formData.get("bookingLocation") ?? "").trim().slice(0, 120) || null;
  const notes = String(formData.get("bookingNotes") ?? "").trim().slice(0, 500) || null;

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  await pauseExpiredFoundingVendors();
  const admin = createServiceRoleClient();
  const { data: product } = await admin
    .from("vendor_products")
    .select("id, title, kind, price_cents, active, frozen, vendor_id, vendors ( id, user_id, business_name, plan_status, is_active )")
    .eq("id", productId)
    .maybeSingle();

  const vendor: any = Array.isArray((product as any)?.vendors) ? (product as any).vendors[0] : (product as any)?.vendors;
  if (!product || product.kind !== "service" || !product.active || product.frozen || !vendor) {
    throw new Error("This service isn't available right now.");
  }
  if (vendor.plan_status !== "active" || !vendor.is_active) {
    throw new Error("This vendor isn't taking bookings right now.");
  }
  if (vendor.user_id && user?.id === vendor.user_id) {
    throw new Error("You can't book your own service.");
  }

  const { error } = await admin.from("vendor_bookings").insert({
    product_id: product.id,
    vendor_id: vendor.id,
    buyer_id: user?.id ?? null,
    buyer_email: email,
    buyer_phone: phone,
    product_title: product.title,
    listed_price_cents: product.price_cents,
    requested_date: requestedDate,
    requested_time: requestedTime,
    location,
    notes,
    status: "requested",
  });
  if (error) throw new Error("Couldn't send your request. Please try again.");

  try {
    await createNotification(admin, {
      userId: vendor.user_id,
      type: "vendor_order",
      title: `New booking request: ${product.title}`,
      body: `${requestedDate ? `For ${requestedDate}. ` : ""}Accept to send a pay link, or decline. Nobody's charged yet.`,
      link: "/vendor#orders",
    });
    const { data: owner } = await admin.auth.admin.getUserById(vendor.user_id);
    if (owner?.user?.email) {
      await sendVendorBookingRequestEmail({
        to: owner.user.email,
        productTitle: product.title,
        requestedDate,
        requestedTime,
        location,
        notes,
        buyerEmail: email,
        buyerPhone: phone,
        portalUrl: `${siteOrigin()}/vendor#orders`,
      });
    }
  } catch (err: any) {
    console.error("Failed to alert vendor of booking request:", err.message);
  }

  redirect(`/vendors/booking-requested?v=${vendor.id}`);
}

// Vendor: accept a request. Optionally override the price and leave a note;
// generates a pay link and emails it to the fan.
export async function acceptVendorBooking(formData: FormData): Promise<VendorActionResult> {
  const owned = await ownVendor();
  if (!owned.ok) return { error: owned.error };
  const { vendor, admin } = owned;

  const bookingId = formData.get("bookingId");
  if (!isUuid(bookingId)) return { error: "Unknown booking." };

  const { data: booking } = await admin
    .from("vendor_bookings")
    .select("id, status, listed_price_cents, product_title, requested_date, buyer_email, pay_token")
    .eq("id", bookingId)
    .eq("vendor_id", vendor.id)
    .maybeSingle();
  if (!booking) return { error: "Unknown booking." };
  if (booking.status !== "requested") return { error: "This request can't be accepted anymore." };

  const priceRaw = formData.get("finalPrice");
  let finalPriceCents = booking.listed_price_cents;
  if (priceRaw != null && String(priceRaw).trim() !== "") {
    const cents = dollarsToCents(priceRaw);
    if (cents === null || cents < 100) return { error: "Price must be at least $1.00." };
    if (cents > 10_000_00) return { error: "Price can't be more than $10,000." };
    finalPriceCents = cents;
  }

  const message = String(formData.get("message") ?? "").trim().slice(0, 500) || null;
  const payToken = booking.pay_token ?? newPayToken();

  const { error } = await admin
    .from("vendor_bookings")
    .update({
      status: "accepted",
      final_price_cents: finalPriceCents,
      vendor_message: message,
      pay_token: payToken,
      accepted_at: new Date().toISOString(),
    })
    .eq("id", booking.id)
    .eq("vendor_id", vendor.id)
    .eq("status", "requested");
  if (error) return { error: error.message };

  try {
    await sendBookingDecisionEmail({
      to: booking.buyer_email,
      productTitle: booking.product_title,
      businessName: vendor.business_name || "Your Fyby vendor",
      accepted: true,
      priceCents: finalPriceCents,
      requestedDate: booking.requested_date,
      vendorMessage: message,
      payUrl: `${siteOrigin()}/book/${payToken}`,
    });
  } catch (err: any) {
    console.error("Failed to email booking acceptance:", err.message);
  }

  revalidatePath("/vendor");
  return { success: true };
}

// Vendor: decline a request (optional note). Nobody is charged.
export async function declineVendorBooking(formData: FormData): Promise<VendorActionResult> {
  const owned = await ownVendor();
  if (!owned.ok) return { error: owned.error };
  const { vendor, admin } = owned;

  const bookingId = formData.get("bookingId");
  if (!isUuid(bookingId)) return { error: "Unknown booking." };

  const { data: booking } = await admin
    .from("vendor_bookings")
    .select("id, status, product_title, requested_date, buyer_email")
    .eq("id", bookingId)
    .eq("vendor_id", vendor.id)
    .maybeSingle();
  if (!booking) return { error: "Unknown booking." };
  if (booking.status !== "requested") return { error: "This request can't be declined anymore." };

  const message = String(formData.get("message") ?? "").trim().slice(0, 500) || null;

  const { error } = await admin
    .from("vendor_bookings")
    .update({ status: "declined", vendor_message: message })
    .eq("id", booking.id)
    .eq("vendor_id", vendor.id)
    .eq("status", "requested");
  if (error) return { error: error.message };

  try {
    await sendBookingDecisionEmail({
      to: booking.buyer_email,
      productTitle: booking.product_title,
      businessName: vendor.business_name || "Your Fyby vendor",
      accepted: false,
      requestedDate: booking.requested_date,
      vendorMessage: message,
    });
  } catch (err: any) {
    console.error("Failed to email booking decline:", err.message);
  }

  revalidatePath("/vendor");
  return { success: true };
}

// Vendor: mark a paid booking completed.
export async function markVendorBookingFulfilled(formData: FormData): Promise<VendorActionResult> {
  const owned = await ownVendor();
  if (!owned.ok) return { error: owned.error };
  const bookingId = formData.get("bookingId");
  if (!isUuid(bookingId)) return { error: "Unknown booking." };
  const { error } = await owned.admin
    .from("vendor_bookings")
    .update({ status: "fulfilled" })
    .eq("id", bookingId)
    .eq("vendor_id", owned.vendor.id)
    .eq("status", "paid");
  if (error) return { error: error.message };
  revalidatePath("/vendor");
  return { success: true };
}

// Public: the fan pays an accepted booking via their secure link
// (app/book/[token]). Creates the Stripe Checkout; completion is handled in
// lib/vendorBookings.ts handleVendorBookingCheckout.
export async function startBookingPayment(formData: FormData) {
  const token = String(formData.get("token") ?? "").trim();
  if (!token) throw new Error("Invalid booking link.");

  const admin = createServiceRoleClient();
  const { data: booking } = await admin
    .from("vendor_bookings")
    .select(
      "id, status, product_title, final_price_cents, listed_price_cents, requested_date, requested_time, buyer_email, vendor_id, vendors ( id, business_name, stripe_account_id, plan_status, is_active )"
    )
    .eq("pay_token", token)
    .maybeSingle();

  const vendor: any = Array.isArray((booking as any)?.vendors) ? (booking as any).vendors[0] : (booking as any)?.vendors;
  if (!booking || !vendor) throw new Error("This booking link isn't valid.");
  if (booking.status === "paid" || booking.status === "fulfilled") throw new Error("This booking is already paid.");
  if (booking.status !== "accepted") throw new Error("This booking can't be paid right now.");
  if (vendor.plan_status !== "active" || !vendor.is_active || !vendor.stripe_account_id) {
    throw new Error("This vendor isn't taking payments right now.");
  }

  const priceCents = booking.final_price_cents ?? booking.listed_price_cents;
  const split = vendorSplit(priceCents, 1, 0);
  const siteUrl = siteOrigin();

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    automatic_tax: { enabled: process.env.STRIPE_TAX_ENABLED === "true" },
    phone_number_collection: { enabled: true },
    billing_address_collection: "required",
    ...(booking.buyer_email ? { customer_email: booking.buyer_email } : {}),
    line_items: [
      {
        price_data: {
          currency: "usd",
          unit_amount: priceCents,
          tax_behavior: "exclusive",
          product_data: {
            name: booking.product_title,
            description: `Service by ${vendor.business_name || "a Fyby vendor"}.${
              booking.requested_date ? ` Booked for ${booking.requested_date}${booking.requested_time ? ` (${booking.requested_time})` : ""}.` : ""
            } ${VENDOR_BUYER_NOTE}`,
          },
        },
        quantity: 1,
      },
    ],
    success_url: `${siteUrl}/vendors/order-success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl}/book/${token}`,
    metadata: {
      type: "vendor_booking",
      booking_id: booking.id,
      vendor_id: vendor.id,
      platform_fee_cents: String(split.platformFeeCents),
      vendor_payout_cents: String(split.vendorPayoutCents),
      ...(booking.requested_date ? { booking_date: booking.requested_date } : {}),
    },
  });

  if (!session.url) throw new Error("Stripe did not return a checkout URL.");
  redirect(session.url);
}

// Open a Vendor storefront for the signed-in user (artist, fan or vendor),
// linked to the same login. Creating a vendors row alongside an existing
// artists row is what "links" the two: both share one user_id, so each
// page can show a cross-link to the other. Safe to call repeatedly.
export async function openVendorStorefront() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/vendor")}`);

  const admin = createServiceRoleClient();
  const { data: existing } = await admin.from("vendors").select("id").eq("user_id", user.id).maybeSingle();
  if (!existing) {
    const { data: profile } = await admin.from("profiles").select("display_name").eq("id", user.id).maybeSingle();
    const { error } = await admin
      .from("vendors")
      .upsert(
        { user_id: user.id, business_name: (profile as any)?.display_name ?? "" },
        { onConflict: "user_id", ignoreDuplicates: true }
      );
    if (error) {
      console.error("[vendors] couldn't open storefront", { userId: user.id, message: error.message });
      redirect(`/accounts?error=${encodeURIComponent("We couldn't open your storefront. Please try again.")}`);
    }
  }
  redirect("/vendor");
}
