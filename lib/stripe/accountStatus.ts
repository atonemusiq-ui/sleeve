import { stripe } from "@/lib/stripe/server";

// A saved stripe_account_id only means the artist STARTED Stripe setup
// (app/actions/stripe-connect.ts saves the id before onboarding). Money can
// only be sent once Stripe has switched on the account's transfers
// capability, i.e. onboarding is finished and verified.
export async function payoutsReady(accountId: string | null | undefined): Promise<boolean> {
  if (!accountId) return false;
  try {
    const account: any = await stripe.v2.core.accounts.retrieve(accountId, {
      include: ["configuration.recipient"],
    });
    const status = account?.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status;
    return status === "active";
  } catch (err: any) {
    console.error(`Couldn't check Stripe account ${accountId}:`, err.message);
    return false;
  }
}
