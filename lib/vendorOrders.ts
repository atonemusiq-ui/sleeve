import type Stripe from "stripe";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { stripe } from "@/lib/stripe/server";
import { transferArtistPayout } from "@/lib/stripe/payouts";
import { createNotification } from "@/lib/notifications";
import { sendVendorOrderEmail } from "@/lib/email";
import { formatCents } from "@/lib/vendors";
import { siteOrigin } from "@/lib/siteUrl";
import { recordFirstVendorSale } from "@/lib/vendorFounding";
import { cancelPrintfulOrder, createPrintfulOrder, externalIdFor } from "@/lib/printful";
import { MERCH_CATALOG, isMerchProductKey } from "@/lib/merchCatalog";

// Full refund or lost dispute on a vendor print-on-demand order: reverse the
// vendor's payout and stop Printful printing if it hasn't started. Partial
// refunds are left for manual review, same rule as the Merch Booth. (A
// vendor's own non-POD products are reconciled by hand, unchanged.)
export async function reverseVendorPodOrders(
  supabase: ReturnType<typeof createServiceRoleClient>,
  paymentIntentId: string,
  opts: { refundedCents?: number; reason: "refund" | "dispute_lost" }
): Promise<void> {
  const { data: orders } = await supabase
    .from("vendor_orders")
    .select("id, total_cents, stripe_transfer_id, status, product_title, vendors ( user_id )")
    .eq("stripe_payment_intent_id", paymentIntentId)
    .eq("is_pod", true)
    .neq("status", "refunded");

  for (const order of orders ?? []) {
    if (opts.reason === "refund" && opts.refundedCents !== undefined && opts.refundedCents < (order.total_cents ?? 0)) {
      console.error(`Partial refund on vendor POD order ${order.id} — needs manual review, nothing reversed.`);
      continue;
    }
    if (order.stripe_transfer_id) {
      try {
        await stripe.transfers.createReversal(order.stripe_transfer_id);
      } catch (err: any) {
        console.error(`Failed to reverse vendor POD payout ${order.stripe_transfer_id}:`, err.message);
      }
    }
    if (order.status === "sent_to_printer") await cancelPrintfulOrder(externalIdFor(order.id));
    await supabase.from("vendor_orders").update({ status: "refunded" }).eq("id", order.id);

    const vendorUserId = (order as any).vendors?.user_id ?? null;
    if (vendorUserId) {
      await createNotification(supabase, {
        userId: vendorUserId,
        type: "vendor_order",
        title: opts.reason === "refund" ? "An order was refunded" : "A chargeback was lost",
        body: `${order.product_title} was refunded to the buyer.`,
        link: "/vendor#orders",
      });
    }
  }
}

// checkout.session.completed for a Fyby Vendors order (metadata.type
// "vendor_order", from app/actions/vendors.ts startVendorCheckout): record
// the order, pay the vendor (item price minus Fyby's cut, plus shipping)
// out of this exact charge, and tell the vendor about it. Safe to redeliver:
// stripe_session_id is unique, so a repeat delivery stops at the insert.
export async function handleVendorCheckout(
  session: Stripe.Checkout.Session
): Promise<{ status: number; body: Record<string, unknown> }> {
  const supabase = createServiceRoleClient();
  const m = session.metadata ?? {};
  const vendorId = m.vendor_id;
  if (!vendorId) return { status: 400, body: { error: "Missing vendor" } };

  const { data: vendor } = await supabase
    .from("vendors")
    .select("id, user_id, business_name, stripe_account_id")
    .eq("id", vendorId)
    .maybeSingle();
  if (!vendor) return { status: 400, body: { error: "Unknown vendor" } };

  // Print-on-demand orders are fulfilled through Printful (like the Merch
  // Booth), so they take a different path.
  if (m.is_pod === "true") {
    return handleVendorPodCheckout(session, supabase, vendor);
  }

  const { data: product } = m.product_id
    ? await supabase.from("vendor_products").select("title, kind").eq("id", m.product_id).maybeSingle()
    : { data: null };

  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : null;
  const quantity = Number(m.quantity ?? 1);
  const payoutCents = Number(m.vendor_payout_cents ?? 0);
  const shippingDetails: any = (session as any).collected_information?.shipping_details ?? (session as any).shipping_details ?? null;

  const { data: order, error } = await supabase
    .from("vendor_orders")
    .insert({
      product_id: m.product_id ?? null,
      vendor_id: vendorId,
      buyer_id: m.buyer_id ?? null,
      buyer_email: session.customer_details?.email ?? null,
      buyer_phone: session.customer_details?.phone ?? null,
      product_title: product?.title ?? "Item",
      kind: product?.kind ?? "product",
      quantity,
      unit_price_cents: Number(m.unit_price_cents ?? 0),
      shipping_cents: Number(m.shipping_cents ?? 0),
      tax_cents: session.total_details?.amount_tax ?? 0,
      total_cents: session.amount_total ?? 0,
      platform_fee_cents: Number(m.platform_fee_cents ?? 0),
      vendor_payout_cents: payoutCents,
      shipping_address: shippingDetails
        ? { name: shippingDetails.name ?? session.customer_details?.name ?? null, ...shippingDetails.address }
        : null,
      stripe_session_id: session.id,
      stripe_payment_intent_id: paymentIntentId,
    })
    .select("id")
    .single();

  if (error) {
    if ((error as any).code === "23505") return { status: 200, body: { received: true, note: "already processed" } };
    console.error("Failed to record vendor order:", error.message);
    return { status: 500, body: { error: "Database error" } };
  }

  if (vendor.stripe_account_id && paymentIntentId && payoutCents > 0) {
    try {
      const transfer = await transferArtistPayout(paymentIntentId, payoutCents, vendor.stripe_account_id, `vendor_order_${order.id}`);
      await supabase.from("vendor_orders").update({ stripe_transfer_id: transfer.id }).eq("id", order.id);
    } catch (err: any) {
      // The order stands; the payout is reconciled by hand in Stripe.
      console.error(`Failed to pay vendor ${vendorId} for order ${order.id}:`, err.message);
    }
  }

  const title = product?.title ?? "an item";
  const isService = product?.kind === "service";
  await createNotification(supabase, {
    userId: vendor.user_id,
    type: "vendor_order",
    title: `New ${isService ? "booking" : "order"}: ${title}`,
    body: `${quantity > 1 ? `${quantity} × ` : ""}${title}. You earn ${formatCents(payoutCents)}.${
      isService ? " Contact the customer to schedule." : " Ship it to the address in your Vendor portal."
    }`,
    link: "/vendor#orders",
  });

  const { data: owner } = await supabase.auth.admin.getUserById(vendor.user_id);
  if (owner?.user?.email) {
    await sendVendorOrderEmail({
      to: owner.user.email,
      productTitle: title,
      quantity,
      payoutCents,
      isService,
      buyerEmail: session.customer_details?.email ?? null,
      portalUrl: `${siteOrigin()}/vendor#orders`,
    });
  }

  await recordFirstVendorSale(supabase, vendor.id);

  return { status: 200, body: { received: true } };
}

// A vendor print-on-demand order: record it, send it to Printful with the
// vendor's design, and pay the vendor their margin only once Printful accepts
// it (so a sale that can't be printed never pays out). Mirrors the Merch
// Booth (lib/merchFulfillment.ts). Safe to redeliver: stripe_session_id is
// unique, so a repeat delivery stops at the insert.
async function handleVendorPodCheckout(
  session: Stripe.Checkout.Session,
  supabase: ReturnType<typeof createServiceRoleClient>,
  vendor: { id: string; user_id: string; business_name: string | null; stripe_account_id: string | null }
): Promise<{ status: number; body: Record<string, unknown> }> {
  const m = session.metadata ?? {};
  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : null;
  const quantity = Number(m.quantity ?? 1);
  const variantId = Number(m.pod_variant_id);
  const unitPriceCents = Number(m.unit_price_cents ?? 0);
  const unitCostCents = Number(m.unit_cost_cents ?? 0);
  const shippingCents = Number(m.shipping_cents ?? 0);
  const payoutCents = Number(m.vendor_payout_cents ?? 0);
  const platformFeeCents = Number(m.platform_fee_cents ?? 0);

  const { data: product } = m.product_id
    ? await supabase
        .from("vendor_products")
        .select("title, pod_product_key, design_url")
        .eq("id", m.product_id)
        .maybeSingle()
    : { data: null };
  const title = (product as any)?.title ?? "Custom item";

  const shippingDetails: any =
    (session as any).collected_information?.shipping_details ?? (session as any).shipping_details ?? null;
  const address = shippingDetails?.address ?? null;
  const shipName = shippingDetails?.name ?? session.customer_details?.name ?? null;

  const { data: order, error } = await supabase
    .from("vendor_orders")
    .insert({
      product_id: m.product_id ?? null,
      vendor_id: vendor.id,
      buyer_id: m.buyer_id ?? null,
      buyer_email: session.customer_details?.email ?? null,
      buyer_phone: session.customer_details?.phone ?? null,
      product_title: title,
      kind: "product",
      is_pod: true,
      pod_variant_id: Number.isFinite(variantId) ? variantId : null,
      quantity,
      unit_price_cents: unitPriceCents,
      unit_cost_cents: Number.isFinite(unitCostCents) ? unitCostCents : null,
      shipping_cents: shippingCents,
      tax_cents: session.total_details?.amount_tax ?? 0,
      total_cents: session.amount_total ?? 0,
      platform_fee_cents: platformFeeCents,
      vendor_payout_cents: payoutCents,
      shipping_address: address ? { name: shipName, ...address } : null,
      stripe_session_id: session.id,
      stripe_payment_intent_id: paymentIntentId,
      status: "paid",
    })
    .select("id")
    .single();

  if (error) {
    if ((error as any).code === "23505") return { status: 200, body: { received: true, note: "already processed" } };
    console.error("Failed to record vendor POD order:", error.message);
    return { status: 500, body: { error: "Database error" } };
  }

  // Send to Printful.
  let status: "sent_to_printer" | "test_mode" | "print_failed" = "print_failed";
  let printfulOrderId: string | null = null;
  const key = (product as any)?.pod_product_key;
  const designUrl = (product as any)?.design_url;

  if (!product || !isMerchProductKey(key) || !designUrl || !address?.line1 || !address.city || !address.postal_code) {
    console.error(`Vendor POD order ${order.id}: missing product or shipping details — not sent to Printful.`);
  } else {
    const result = await createPrintfulOrder({
      externalId: externalIdFor(order.id),
      recipient: {
        name: shipName ?? "Fyby customer",
        address1: address.line1,
        address2: address.line2 ?? null,
        city: address.city,
        state_code: address.state ?? null,
        country_code: address.country ?? "US",
        zip: address.postal_code,
        email: session.customer_details?.email ?? null,
        phone: session.customer_details?.phone ?? null,
      },
      variantId,
      quantity,
      fileType: MERCH_CATALOG[key].fileType,
      fileUrl: designUrl,
      retailPriceCents: unitPriceCents,
    });
    if (result.mode === "test") status = "test_mode";
    else if (result.mode === "live") {
      status = "sent_to_printer";
      printfulOrderId = result.orderId;
    } else {
      console.error(`Vendor POD order ${order.id}: Printful rejected it — ${result.message}. Vendor not paid; needs review.`);
    }
  }

  // Pay the vendor their margin, only if the order is actually being printed.
  let transferId: string | null = null;
  if (status !== "print_failed" && vendor.stripe_account_id && paymentIntentId && payoutCents > 0) {
    try {
      const transfer = await transferArtistPayout(paymentIntentId, payoutCents, vendor.stripe_account_id, `vendor_pod_${order.id}`);
      transferId = transfer.id;
    } catch (err: any) {
      console.error(`Vendor POD order ${order.id}: payout transfer failed —`, err.message);
    }
  }

  await supabase
    .from("vendor_orders")
    .update({ status, printful_order_id: printfulOrderId, stripe_transfer_id: transferId })
    .eq("id", order.id);

  await createNotification(supabase, {
    userId: vendor.user_id,
    type: "vendor_order",
    title: status === "print_failed" ? `Order needs attention: ${title}` : `New order: ${title}`,
    body:
      status === "print_failed"
        ? `${title} sold, but the print order needs attention. Fyby is on it.`
        : `${quantity > 1 ? `${quantity} × ` : ""}${title}. You earn ${formatCents(payoutCents)}. Fyby's print partner makes and ships it — nothing for you to do.`,
    link: "/vendor#orders",
  });

  const { data: owner } = await supabase.auth.admin.getUserById(vendor.user_id);
  if (owner?.user?.email) {
    await sendVendorOrderEmail({
      to: owner.user.email,
      productTitle: title,
      quantity,
      payoutCents,
      isService: false,
      buyerEmail: session.customer_details?.email ?? null,
      portalUrl: `${siteOrigin()}/vendor#orders`,
    });
  }

  // An order that couldn't be printed pays the vendor nothing, so it isn't
  // their first sale.
  if (status === "sent_to_printer") await recordFirstVendorSale(supabase, vendor.id);

  return { status: 200, body: { received: true } };
}
