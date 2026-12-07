import { stripe } from "@/lib/stripe/server";

// A saved stripe_account_id only means the artist STARTED Stripe setup
// (app/actions/stripe-connect.ts saves the id before onboarding). Money can
// only be sent once Stripe has switched on the account's transfers
// capability, i.e. onboarding is finished and verified.
export async function payoutsReady(accountId: string | null | undefined): Promise<boolean> {
  return (await payoutStatus(accountId)) === "active";
}

// The transfers capability's raw status: "active" (can be paid), "pending"
// (details submitted, Stripe is reviewing), "restricted"/"unsupported"
// (something still needed), or null (no account / couldn't check). Used by
// the new-artist wizard (lib/onboarding.ts) to tell "still reviewing" apart
// from "never finished".
export async function payoutStatus(accountId: string | null | undefined): Promise<string | null> {
  if (!accountId) return null;
  try {
    const account: any = await stripe.v2.core.accounts.retrieve(accountId, {
      include: ["configuration.recipient"],
    });
    return account?.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status ?? null;
  } catch (err: any) {
    console.error(`Couldn't check Stripe account ${accountId}:`, err.message);
    return null;
  }
}
