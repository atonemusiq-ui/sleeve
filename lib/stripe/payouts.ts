import { stripe } from "@/lib/stripe/server";

// Sends an artist their cut of a payment that landed in the platform's own
// Stripe balance, using Stripe's "separate charges and transfers" pattern:
// `source_transaction` ties the transfer to the original charge, so the money
// moves out of that specific payment rather than the platform's general
// balance (which may not have settled funds yet).
//
// Shared by both webhook destinations — one-time purchases and gifts in
// app/api/webhooks/stripe/route.ts, Super Fan subscription invoices in
// app/api/webhooks/stripe-subscriptions/route.ts — so the payout mechanics
// only exist in one place.
export async function transferArtistPayout(
  paymentIntentId: string,
  amountCents: number,
  stripeAccountId: string,
  transferGroup: string,
  // Optional Stripe idempotency key. lib/stripe/owed.ts passes one per owed
  // sale, so two catch-up runs at once can never pay the same sale twice.
  idempotencyKey?: string
) {
  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, {
    expand: ["latest_charge"],
  });
  const charge =
    typeof paymentIntent.latest_charge === "string" ? null : paymentIntent.latest_charge;
  const chargeId = charge?.id;

  // Catch-up payouts (lib/stripe/owed.ts) can run long after the sale. Never
  // send a share of money the buyer got back or is disputing. Without a
  // charge the transfer would come out of Fyby's own balance instead.
  if (!charge || !chargeId) {
    throw new Error(`Payment ${paymentIntentId} has no charge to pay out of.`);
  }
  if (charge.amount_refunded > 0 || charge.disputed) {
    throw new Error(`Payment ${paymentIntentId} was refunded or disputed; payout needs a manual look.`);
  }

  return stripe.transfers.create(
    {
      amount: amountCents,
      currency: "usd",
      destination: stripeAccountId,
      source_transaction: chargeId,
      transfer_group: transferGroup,
    },
    idempotencyKey ? { idempotencyKey } : undefined
  );
}
