import type Stripe from "stripe";
import { randomUUID } from "crypto";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { transferArtistPayout } from "@/lib/stripe/payouts";
import { createNotification } from "@/lib/notifications";
import { sendVendorOrderEmail } from "@/lib/email";
import { formatCents } from "@/lib/vendors";
import { siteOrigin } from "@/lib/siteUrl";
import { recordFirstVendorSale } from "@/lib/vendorFounding";

export function newPayToken(): string {
  return randomUUID().replace(/-/g, "");
}

// checkout.session.completed for a Fyby Vendors *booking* payment
// (metadata.type "vendor_booking", from app/actions/vendors.ts
// startBookingPayment). The booking already exists at status 'accepted';
// here we mark it paid, pay the vendor their cut out of this exact charge,
// and tell the vendor. Safe to redeliver: we only act on an 'accepted'
// booking and stamp stripe_session_id, so a repeat delivery is a no-op.
export async function handleVendorBookingCheckout(
  session: Stripe.Checkout.Session
): Promise<{ status: number; body: Record<string, unknown> }> {
  const supabase = createServiceRoleClient();
  const m = session.metadata ?? {};
  const bookingId = m.booking_id;
  if (!bookingId) return { status: 400, body: { error: "Missing booking" } };

  const { data: booking } = await supabase
    .from("vendor_bookings")
    .select("id, vendor_id, product_title, status, final_price_cents, listed_price_cents, requested_date")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return { status: 400, body: { error: "Unknown booking" } };

  // Only an accepted-but-unpaid booking should transition to paid. A booking
  // already paid (redelivered event) or no longer accepted is a no-op.
  if (booking.status !== "accepted") {
    return { status: 200, body: { received: true, note: "already processed" } };
  }

  const { data: vendor } = await supabase
    .from("vendors")
    .select("id, user_id, business_name, stripe_account_id")
    .eq("id", booking.vendor_id)
    .maybeSingle();
  if (!vendor) return { status: 400, body: { error: "Unknown vendor" } };

  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : null;
  const platformFeeCents = Number(m.platform_fee_cents ?? 0);
  const payoutCents = Number(m.vendor_payout_cents ?? 0);

  // Flip to paid, guarding on status so two concurrent deliveries can't both
  // pay. The .eq("status","accepted") makes the update itself the lock.
  const { data: claimed, error: claimError } = await supabase
    .from("vendor_bookings")
    .update({
      status: "paid",
      paid_at: new Date().toISOString(),
      platform_fee_cents: platformFeeCents,
      vendor_payout_cents: payoutCents,
      stripe_session_id: session.id,
      stripe_payment_intent_id: paymentIntentId,
    })
    .eq("id", booking.id)
    .eq("status", "accepted")
    .select("id")
    .maybeSingle();

  if (claimError) {
    // Unique violation on stripe_session_id = a concurrent delivery won.
    if ((claimError as any).code === "23505") return { status: 200, body: { received: true, note: "already processed" } };
    console.error("Failed to mark booking paid:", claimError.message);
    return { status: 500, body: { error: "Database error" } };
  }
  if (!claimed) return { status: 200, body: { received: true, note: "already processed" } };

  if (vendor.stripe_account_id && paymentIntentId && payoutCents > 0) {
    try {
      const transfer = await transferArtistPayout(paymentIntentId, payoutCents, vendor.stripe_account_id, `vendor_booking_${booking.id}`);
      await supabase.from("vendor_bookings").update({ stripe_transfer_id: transfer.id }).eq("id", booking.id);
    } catch (err: any) {
      console.error(`Failed to pay vendor ${vendor.id} for booking ${booking.id}:`, err.message);
    }
  }

  await createNotification(supabase, {
    userId: vendor.user_id,
    type: "vendor_order",
    title: `Booking confirmed: ${booking.product_title}`,
    body: `${booking.product_title} is paid and confirmed${
      booking.requested_date ? ` for ${booking.requested_date}` : ""
    }. You earn ${formatCents(payoutCents)}. Contact the customer to finalize the time.`,
    link: "/vendor#orders",
  });

  const { data: owner } = await supabase.auth.admin.getUserById(vendor.user_id);
  if (owner?.user?.email) {
    await sendVendorOrderEmail({
      to: owner.user.email,
      productTitle: booking.product_title,
      quantity: 1,
      payoutCents,
      isService: true,
      buyerEmail: session.customer_details?.email ?? null,
      portalUrl: `${siteOrigin()}/vendor#orders`,
    });
  }

  await recordFirstVendorSale(supabase, vendor.id);

  return { status: 200, body: { received: true } };
}
