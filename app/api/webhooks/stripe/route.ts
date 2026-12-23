import { stripe } from "@/lib/stripe/server";
import { transferArtistPayout } from "@/lib/stripe/payouts";
import { commissionCents, isFybyDay, payoutCents, planOf } from "@/lib/plans";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { createNotification } from "@/lib/notifications";
import { PREMIERE_TIERS, isPremiereTier } from "@/lib/radio";
import { videoPremiereWindow } from "@/lib/fybyTvServer";
import { premiereWindow } from "@/lib/radioPremiere";
import { sendArtistSaleEmail, sendGiftClaimEmail, sendGuestPurchaseEmail } from "@/lib/email";
import { siteOrigin } from "@/lib/siteUrl";
import { formatReleaseDate, isPreorder } from "@/lib/preorder";
import { LICENSE_TIERS, isLicenseTier } from "@/lib/licensing";
import { handleVendorCheckout, reverseVendorPodOrders } from "@/lib/vendorOrders";
import { handleVendorBookingCheckout } from "@/lib/vendorBookings";
import { handleMerchCheckout, reverseMerchOrders, setMerchDisputeStatus } from "@/lib/merchFulfillment";
import { randomUUID } from "crypto";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import type Stripe from "stripe";

// Emails the artist that a fan just bought their song or album. Best-effort:
// the purchase is already recorded, so a failed lookup or send is logged and
// never fails the webhook (which would make Stripe retry the whole sale).
async function emailArtistAboutSale(
  supabase: Supabase,
  artistUserId: string,
  itemTitle: string,
  isAlbum: boolean,
  earningsCents: number
) {
  try {
    const { data: userData } = await supabase.auth.admin.getUserById(artistUserId);
    const to = userData?.user?.email;
    if (!to) return;
    const { data: profile } = await supabase
      .from("profiles")
      .select("display_name")
      .eq("id", artistUserId)
      .maybeSingle();
    // siteOrigin() uses the trusted host Stripe posted to (www.getfyby.com),
    // so the dashboard link is right even if NEXT_PUBLIC_SITE_URL is wrong.
    const siteUrl = siteOrigin();
    await sendArtistSaleEmail({
      to,
      artistName: ((profile as any)?.display_name ?? "there").trim(),
      itemTitle,
      isAlbum,
      earningsCents,
      dashboardUrl: `${siteUrl}/dashboard/catalog`,
    });
  } catch (err: any) {
    console.error("Failed to email artist about sale:", err.message);
  }
}

// Emails a guest buyer (no account) the link to play and download what they
// bought. Best-effort, like the artist's sale email above.
async function emailGuestTheirMusic(
  supabase: Supabase,
  sessionId: string,
  to: string,
  artistUserId: string | null,
  item: { title: string; isAlbum: boolean; releaseAt: string | null }
) {
  try {
    const { data: profile } = artistUserId
      ? await supabase.from("profiles").select("display_name").eq("id", artistUserId).maybeSingle()
      : { data: null };
    await sendGuestPurchaseEmail({
      to,
      itemTitle: item.title,
      artistName: (profile as any)?.display_name ?? "the artist",
      isAlbum: item.isAlbum,
      releaseDate: item.releaseAt && isPreorder(item.releaseAt) ? formatReleaseDate(item.releaseAt) : null,
      musicUrl: `${siteOrigin()}/success?session_id=${encodeURIComponent(sessionId)}`,
    });
  } catch (err: any) {
    console.error("Failed to email guest their music:", err.message);
  }
}

// Best-effort side effect for a completed single-track purchase made from a
// shared referral link (app/artists/[id]/FanReferralLink.tsx). Logs the
// referral by upserting the buyer into artist_fans, same table/shape as a
// mailing-list signup (app/actions/artistHub.ts's joinMailingList) — a
// purchase makes someone a fan of the artist either way. Plain insert +
// 23505 (unique-violation) swallow rather than an upsert with onConflict,
// for the exact reason explained on joinMailingList: under RLS, an anon/
// service-role write can't safely evaluate ON CONFLICT DO NOTHING without
// SELECT visibility into a possible existing row. Never throws — a broken
// referral log should never fail a payment that already went through.
async function logPurchaseReferral(
  supabase: Supabase,
  artistId: string,
  buyerEmail: string | null,
  referredByFanId: string | null
) {
  if (!referredByFanId || !buyerEmail) return;

  try {
    const { error } = await supabase
      .from("artist_fans")
      .insert({ artist_id: artistId, fan_email: buyerEmail, referred_by_fan_id: referredByFanId });
    if (error && (error as any).code !== "23505") {
      console.error("Failed to log purchase referral:", error.message);
    }
  } catch (err: any) {
    console.error("Failed to log purchase referral:", err.message);
  }
}

// Stripe needs the raw, unparsed request body to verify the webhook
// signature, so we don't let Next.js parse it as JSON first.
export const runtime = "nodejs";

type Supabase = ReturnType<typeof createServiceRoleClient>;

// Splits `totalCents` across `weights` proportionally, with the rounding
// remainder assigned to the last entry so the parts always sum to exactly
// `totalCents` (never off by a cent from float rounding). Used to divide an
// album's flat bundle price across its constituent tracks, weighted by each
// track's own price_cents — a $10, 4-track album where one track normally
// sells for $5 and the other three for $1 each ($8 total list price) gives
// that track 5/8 of the $10, not an even quarter.
function splitProportionally(totalCents: number, weights: number[]): number[] {
  const weightSum = weights.reduce((a, b) => a + b, 0);

  if (weightSum <= 0) {
    // No usable weights (e.g. every track priced $0) — fall back to an even
    // split rather than dividing by zero.
    const n = weights.length;
    const base = Math.floor(totalCents / n);
    const remainder = totalCents - base * n;
    return weights.map((_, i) => base + (i < remainder ? 1 : 0));
  }

  const shares = weights.map((w) => Math.floor((totalCents * w) / weightSum));
  const allocated = shares.reduce((a, b) => a + b, 0);
  shares[shares.length - 1] += totalCents - allocated;
  return shares;
}

// Spreads an album's total fee across its tracks' amounts so the parts sum to
// exactly `feeCents`. Rounds the running total rather than each part, so no
// track's fee can go negative or exceed that track's own amount.
function splitFeeAcross(feeCents: number, amounts: number[]): number[] {
  const total = amounts.reduce((a, b) => a + b, 0);
  if (total <= 0) return amounts.map(() => 0);
  let amountSoFar = 0;
  let feeSoFar = 0;
  return amounts.map((amount) => {
    amountSoFar += amount;
    const feeThrough = Math.floor((feeCents * amountSoFar) / total);
    const share = feeThrough - feeSoFar;
    feeSoFar = feeThrough;
    return share;
  });
}

// Splits a track's contributor royalties out of the artist's payout for one
// purchase. A contributor who has connected Stripe (see
// app/contributor-onboard/[token] and app/actions/contributor-connect.ts)
// gets paid directly out of the same charge as the artist's own transfer
// (Stripe's "separate charges and transfers" pattern, same as
// transferArtistPayout in lib/stripe/payouts.ts) — their contributor_payouts
// row is recorded 'paid' immediately, with the transfer id attached so a
// refund can reverse it later. A contributor who hasn't connected yet still gets the original
// bookkeeping-only 'owed' row, unchanged from before this feature — the
// artist settles that one by hand, and keeps receiving that contributor's
// share themselves. Returns the total cents actually diverted to onboarded
// contributors, so the caller pays the artist only the remainder.
async function payContributorsAndRecordPayouts(
  supabase: Supabase,
  paymentIntentId: string | null,
  trackId: string,
  purchaseId: string,
  artistPayoutCents: number,
  // Which ledger column purchaseId belongs in: a normal sale's purchases row,
  // or a license sale's license_purchases row (lib/licensing.ts).
  ledgerColumn: "purchase_id" | "license_purchase_id" = "purchase_id"
): Promise<number> {
  const { data: contributors } = await supabase
    .from("contributors")
    .select("id, percentage, stripe_account_id")
    .eq("track_id", trackId);

  if (!contributors || contributors.length === 0) return 0;

  let divertedCents = 0;

  for (const contributor of contributors) {
    const amountCents = Math.round((artistPayoutCents * Number(contributor.percentage)) / 100);
    if (amountCents <= 0) continue;

    if (contributor.stripe_account_id && paymentIntentId) {
      try {
        const transfer = await transferArtistPayout(
          paymentIntentId,
          amountCents,
          contributor.stripe_account_id,
          purchaseId
        );
        divertedCents += amountCents;
        const { error: payoutError } = await supabase.from("contributor_payouts").insert({
          contributor_id: contributor.id,
          [ledgerColumn]: purchaseId,
          amount_owed_cents: amountCents,
          status: "paid",
          paid_at: new Date().toISOString(),
          stripe_transfer_id: transfer.id,
        });
        if (payoutError) console.error("Failed to record paid contributor payout:", payoutError.message);
        continue;
      } catch (transferErr: any) {
        // Falls through to the manual-pay ledger below — better to owe them
        // visibly than to silently drop their share because their connected
        // account couldn't yet receive a transfer for some reason.
        console.error(`Failed to pay contributor ${contributor.id} directly:`, transferErr.message);
      }
    }

    const { error: payoutError } = await supabase.from("contributor_payouts").insert({
      contributor_id: contributor.id,
      [ledgerColumn]: purchaseId,
      amount_owed_cents: amountCents,
      status: "owed",
    });
    if (payoutError) console.error("Failed to record contributor payout:", payoutError.message);
  }

  return divertedCents;
}

// Transfers `amountCents` to `stripeAccountId` out of the specific charge
// that funded this payment (Stripe's recommended "separate charges and
// transfers" pattern), rather than drawing from the platform's general
// available balance. Shared by both the single-track and album paths — an
// album purchase still makes exactly one transfer, for the combined payout
// across all its tracks, not one per track. Returns the created Transfer so
// callers can persist its id on the purchase row(s) — that id is what lets a
// later refund/dispute reverse this exact transfer (see
// reverseArtistPayoutsAndVoidContributors below) instead of guessing.
// Claws back a gift or a Super Fan subscription payout when its charge is
// refunded or its dispute is lost. Neither lives in `purchases`, so the two
// branches that handle those events -- which look the payment intent up there
// and return early when they find nothing -- would leave the artist's
// transfer sitting in their connected account while the platform absorbs the
// full reversal out of its own balance, with nothing recording that it
// happened.
//
// Full reversals only. A gift or a month's subscription is one indivisible
// amount, so there is none of the per-track apportioning
// reverseArtistPayoutsAndVoidContributors has to do for an album.
//
// The row is marked whether or not the reversal call succeeds, so a
// redelivered event (charge.refunded and charge.dispute.closed can both fire
// for one payment intent) doesn't try again forever. A failure is logged
// loudly instead -- same call as the transfer paths above, where a failed
// reversal is real money to reconcile by hand in the Stripe dashboard.
async function reverseNonPurchasePayouts(supabase: Supabase, paymentIntentId: string) {
  // License sales (lib/licensing.ts): end the license, claw back the
  // artist's net transfer, and void or reverse each contributor's share --
  // the same treatment reverseArtistPayoutsAndVoidContributors gives a
  // track sale, against the license ledger instead.
  const { data: licenses } = await supabase
    .from("license_purchases")
    .select("id, stripe_transfer_id, artist_net_payout_cents, artist_payout_cents")
    .eq("stripe_payment_intent_id", paymentIntentId)
    .neq("status", "refunded");

  for (const license of licenses ?? []) {
    const amount = license.artist_net_payout_cents ?? license.artist_payout_cents ?? 0;
    if (license.stripe_transfer_id && amount > 0) {
      try {
        await stripe.transfers.createReversal(license.stripe_transfer_id, { amount });
      } catch (err: any) {
        console.error(`Failed to reverse license transfer ${license.stripe_transfer_id}:`, err.message);
      }
    }

    await supabase
      .from("contributor_payouts")
      .update({ status: "voided" })
      .eq("license_purchase_id", license.id)
      .eq("status", "owed");

    const { data: paidShares } = await supabase
      .from("contributor_payouts")
      .select("id, stripe_transfer_id")
      .eq("license_purchase_id", license.id)
      .eq("status", "paid")
      .not("stripe_transfer_id", "is", null);

    for (const share of paidShares ?? []) {
      try {
        await stripe.transfers.createReversal(share.stripe_transfer_id as string);
        await supabase.from("contributor_payouts").update({ status: "voided" }).eq("id", share.id);
      } catch (err: any) {
        console.error(`Failed to reverse contributor license transfer ${share.stripe_transfer_id}:`, err.message);
      }
    }

    await supabase.from("license_purchases").update({ status: "refunded" }).eq("id", license.id);
  }

  const { data: gifts } = await supabase
    .from("gifts")
    .select("id, stripe_transfer_id")
    .eq("stripe_payment_intent_id", paymentIntentId)
    .is("refunded_at", null);

  for (const gift of gifts ?? []) {
    if (gift.stripe_transfer_id) {
      try {
        await stripe.transfers.createReversal(gift.stripe_transfer_id);
      } catch (err: any) {
        console.error(`Failed to reverse gift transfer ${gift.stripe_transfer_id}:`, err.message);
      }
    }

    await supabase
      .from("gifts")
      .update({ refunded_at: new Date().toISOString() })
      .eq("id", gift.id);
  }

  const { data: payouts } = await supabase
    .from("subscription_payouts")
    .select("id, stripe_transfer_id")
    .eq("stripe_payment_intent_id", paymentIntentId)
    // Unsent ones too: left as they are, lib/stripe/owed.ts would still pay
    // the artist for a month the fan got back.
    .in("status", ["paid", "unpaid", "failed"]);

  for (const payout of payouts ?? []) {
    if (payout.stripe_transfer_id) {
      try {
        await stripe.transfers.createReversal(payout.stripe_transfer_id);
      } catch (err: any) {
        console.error(
          `Failed to reverse Super Fan payout transfer ${payout.stripe_transfer_id}:`,
          err.message
        );
      }
    }

    await supabase
      .from("subscription_payouts")
      .update({ status: "reversed" })
      .eq("id", payout.id);
  }
}

// Claws back the artist's payout when a purchase is refunded or a dispute is
// lost. Groups by transfer id first so an album's single combined transfer
// (see transferArtistPayout in lib/stripe/payouts.ts) is reversed once for
// its full amount rather than once per track. A contributor payout still sitting at 'owed'
// for one of these purchases is voided — that money was never actually sent
// anywhere yet, so the ledger just drops it. A payout already 'paid' came
// out of the artist's own pocket at that point, not the platform's Stripe
// balance, so there's nothing here to claw back from the contributor; it's
// left as-is and worth a manual look if it happens often.
async function reverseArtistPayoutsAndVoidContributors(
  supabase: Supabase,
  purchases: {
    id: string;
    stripe_transfer_id: string | null;
    artist_payout_cents: number | null;
    artist_net_payout_cents?: number | null;
  }[]
) {
  // Grouped by transfer id so an album's single combined transfer is
  // reversed once for its full amount rather than once per track. Uses the
  // net amount actually sent to the artist (artist_net_payout_cents) where
  // it's set — a purchase made before this column existed, or one with no
  // Stripe-onboarded contributors, falls back to the gross artist_payout_cents,
  // which is the same number in that case anyway.
  const byTransfer = new Map<string, number>();
  for (const p of purchases) {
    // Skip markers like "unpayable_old_stripe_account" (lib/stripe/owed.ts):
    // no transfer was ever made, so there is nothing to reverse.
    if (!p.stripe_transfer_id || !p.stripe_transfer_id.startsWith("tr_")) continue;
    const amount = p.artist_net_payout_cents ?? p.artist_payout_cents ?? 0;
    byTransfer.set(p.stripe_transfer_id, (byTransfer.get(p.stripe_transfer_id) ?? 0) + amount);
  }

  for (const [transferId, amount] of byTransfer) {
    if (amount <= 0) continue;
    try {
      await stripe.transfers.createReversal(transferId, { amount });
    } catch (err: any) {
      // Could mean it's already been reversed (e.g. a redelivered event), or
      // the connected account can't cover it. Either way, log loudly instead
      // of silently swallowing it — this is real money to reconcile by hand
      // in the Stripe dashboard if the automatic path failed.
      console.error(`Failed to reverse transfer ${transferId}:`, err.message);
    }
  }

  const purchaseIds = purchases.map((p) => p.id);
  if (!purchaseIds.length) return;

  // A contributor share still sitting at 'owed' was never actually sent
  // anywhere — void it outright.
  await supabase
    .from("contributor_payouts")
    .update({ status: "voided" })
    .in("purchase_id", purchaseIds)
    .eq("status", "owed");

  // A contributor share that WAS already paid directly via Stripe (see
  // payContributorsAndRecordPayouts) came out of the same charge as the
  // artist's own cut, so it needs the same reversal treatment, not just a
  // status flip.
  const { data: paidContributorPayouts } = await supabase
    .from("contributor_payouts")
    .select("id, stripe_transfer_id")
    .in("purchase_id", purchaseIds)
    .eq("status", "paid")
    .not("stripe_transfer_id", "is", null);

  for (const payout of paidContributorPayouts ?? []) {
    try {
      await stripe.transfers.createReversal(payout.stripe_transfer_id as string);
      await supabase.from("contributor_payouts").update({ status: "voided" }).eq("id", payout.id);
    } catch (err: any) {
      console.error(`Failed to reverse contributor transfer ${payout.stripe_transfer_id}:`, err.message);
    }
  }
}

export async function POST(req: Request) {
  const body = await req.text();
  const signature = headers().get("stripe-signature");

  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  // Two Stripe event destinations point at this same URL: the original
  // "Fyby production" one (checkout.session.completed, etc.) and a second
  // "Fyby production - refunds & disputes" one added for charge.refunded /
  // charge.dispute.created / charge.dispute.closed — Stripe's dashboard
  // rejected adding those three events to the original destination because
  // it uses the newer "thin" payload style, which those classic events
  // don't support ("This event is not compatible with this destination"),
  // so a second, "Snapshot"-style destination was the only way to receive
  // them. Each destination signs with its own secret, so a signature that
  // fails against the primary secret is tried against the second one before
  // being rejected outright.
  const webhookSecrets = [
    process.env.STRIPE_WEBHOOK_SECRET,
    process.env.STRIPE_WEBHOOK_SECRET_REFUNDS,
  ].filter((s): s is string => Boolean(s));

  let event: Stripe.Event | null = null;
  let verificationError: any = null;
  for (const secret of webhookSecrets) {
    try {
      event = stripe.webhooks.constructEvent(body, signature, secret);
      verificationError = null;
      break;
    } catch (err: any) {
      verificationError = err;
    }
  }

  if (!event) {
    console.error("Webhook signature verification failed:", verificationError?.message);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  // "completed" only means the buyer finished the checkout page. With a
  // payment method that settles later the session arrives "unpaid", and
  // Stripe sends async_payment_succeeded once the money is really there --
  // so nothing is delivered or paid out until one of the two says so.
  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded"
  ) {
    const session = event.data.object as Stripe.Checkout.Session;

    if (session.payment_status === "unpaid") {
      return NextResponse.json({ received: true, note: "waiting for payment to settle" });
    }

    // Fyby Engine ad campaign (app/actions/ads.ts's startAdCampaign): the
    // budget is paid, so the campaign moves to review. Nothing runs until an
    // admin approves it at /admin/ads; a rejection is refunded there.
    if (session.metadata?.type === "ad_campaign") {
      const campaignId = session.metadata?.campaign_id ?? null;
      if (!campaignId) {
        console.error("Ad campaign webhook missing campaign_id:", session.metadata);
        return NextResponse.json({ error: "Missing metadata" }, { status: 400 });
      }
      const supabase = createServiceRoleClient();
      await supabase
        .from("ad_campaigns")
        .update({
          status: "in_review",
          stripe_payment_intent_id: typeof session.payment_intent === "string" ? session.payment_intent : null,
        })
        .eq("id", campaignId)
        .eq("status", "pending_payment");
      return NextResponse.json({ received: true });
    }

    // Merch Booth order (app/actions/merch.ts's startMerchCheckout): record
    // it, send it to Printful, pay the artist. All in lib/merchFulfillment.ts.
    if (session.metadata?.type === "merch") {
      const result = await handleMerchCheckout(session);
      return NextResponse.json(result.body, { status: result.status });
    }

    // Fyby Vendors order (app/actions/vendors.ts startVendorCheckout).
    if (session.metadata?.type === "vendor_order") {
      const result = await handleVendorCheckout(session);
      return NextResponse.json(result.body, { status: result.status });
    }

    // Fyby Vendors booking payment (app/actions/vendors.ts
    // startBookingPayment) — a fan paying an accepted service request.
    if (session.metadata?.type === "vendor_booking") {
      const result = await handleVendorBookingCheckout(session);
      return NextResponse.json(result.body, { status: result.status });
    }

    // The Vendor Pro plan checkout is a subscription; it's activated by the
    // subscriptions webhook, not here.
    if (session.metadata?.type === "vendor_plan_subscription") {
      return NextResponse.json({ received: true });
    }

    // Same for artist plans (app/actions/plans.ts) and Super Fan
    // subscriptions (app/actions/superfan.ts): the subscriptions webhook
    // records both. Acknowledge them here, or they fall through to the
    // track/album branch below and Stripe gets a 400 and keeps retrying.
    if (
      session.metadata?.type === "artist_plan_subscription" ||
      session.metadata?.type === "superfan_subscription"
    ) {
      return NextResponse.json({ received: true });
    }

    // The bio video feature (app/actions/video.ts's startVideoUnlockCheckout)
    // is a flat Fyby platform fee, not a fan purchase — no track/album, no
    // artist payout transfer, just unlocking a tier on the artist's own row.
    // Handled before the track/album branches below since it has neither
    // track_id nor album_id in its metadata.
    if (session.metadata?.type === "video_unlock") {
      const artistId = session.metadata?.artist_id ?? null;
      const tier = session.metadata?.tier ?? null;

      if (!artistId || !tier) {
        console.error("Video-unlock webhook missing expected metadata:", session.metadata);
        return NextResponse.json({ error: "Missing metadata" }, { status: 400 });
      }

      const supabase = createServiceRoleClient();
      const { error } = await supabase
        .from("artists")
        .update({ video_tier: tier, video_unlocked_at: new Date().toISOString() })
        .eq("id", artistId);

      if (error) {
        console.error("Failed to unlock video tier:", error.message);
        return NextResponse.json({ error: "Database error" }, { status: 500 });
      }

      return NextResponse.json({ received: true });
    }

    // Same shape as the video_unlock branch above: a flat Fyby review fee,
    // not a fan purchase — no artist payout transfer. Moves the track into
    // the admin review queue (app/admin/verifications/page.tsx) now that
    // payment is actually confirmed; the note itself was already saved by
    // app/actions/verification.ts's startVerificationCheckout ahead of
    // checkout.
    if (session.metadata?.type === "track_verification") {
      const verifyTrackId = session.metadata?.track_id ?? null;

      if (!verifyTrackId) {
        console.error("Verification webhook missing expected metadata:", session.metadata);
        return NextResponse.json({ error: "Missing metadata" }, { status: 400 });
      }

      const supabase = createServiceRoleClient();
      const { error } = await supabase
        .from("tracks")
        .update({ verification_status: "pending", verification_requested_at: new Date().toISOString() })
        .eq("id", verifyTrackId);

      if (error) {
        console.error("Failed to record verification request:", error.message);
        return NextResponse.json({ error: "Database error" }, { status: 500 });
      }

      return NextResponse.json({ received: true });
    }

    // Fyby Radio Premiere (app/actions/radioPremiere.ts): a flat Fyby fee
    // like the two branches above, no artist transfer. Writes the premiere
    // now that payment is confirmed. stripe_session_id is unique, so a
    // retried delivery of this same event is a no-op instead of a second
    // premiere.
    if (session.metadata?.type === "radio_premiere") {
      const premiereTrackId = session.metadata?.track_id ?? null;
      const premiereArtistId = session.metadata?.artist_id ?? null;
      const premiereTier = session.metadata?.tier ?? null;

      if (!premiereTrackId || !premiereArtistId || !isPremiereTier(premiereTier)) {
        console.error("Radio premiere webhook missing expected metadata:", session.metadata);
        return NextResponse.json({ error: "Missing metadata" }, { status: 400 });
      }

      const supabase = createServiceRoleClient();
      const { data: existing } = await supabase
        .from("radio_premieres")
        .select("id")
        .eq("stripe_session_id", session.id)
        .maybeSingle();
      if (existing) return NextResponse.json({ received: true });

      const window = await premiereWindow(premiereTrackId, premiereTier);
      const { error } = await supabase.from("radio_premieres").insert({
        track_id: premiereTrackId,
        artist_id: premiereArtistId,
        tier: premiereTier,
        starts_at: window.startsAt,
        ends_at: window.endsAt,
        amount_cents: session.amount_total ?? 0,
        stripe_session_id: session.id,
      });

      // 23505 = unique violation: a concurrent retry already recorded it.
      if (error && error.code !== "23505") {
        console.error("Failed to record radio premiere:", error.message);
        return NextResponse.json({ error: "Database error" }, { status: 500 });
      }

      return NextResponse.json({ received: true });
    }

    // Fyby TV Video Premiere (app/actions/fybyTv.ts): a flat Fyby fee, no
    // artist transfer. Publishes the premiere to the homepage player now
    // that payment is confirmed; stripe_session_id is unique, so a retried
    // delivery is a no-op.
    if (session.metadata?.type === "video_premiere") {
      const m: Record<string, string> = session.metadata ?? {};
      const tvTier = m.tier;
      if (!m.artist_id || !isPremiereTier(tvTier) || !m.title || !m.video_url) {
        console.error("Video premiere webhook missing expected metadata:", session.metadata);
        return NextResponse.json({ error: "Missing metadata" }, { status: 400 });
      }

      const supabase = createServiceRoleClient();
      const { data: existing } = await supabase
        .from("fyby_tv_videos")
        .select("id")
        .eq("stripe_session_id", session.id)
        .maybeSingle();
      if (existing) return NextResponse.json({ received: true });

      const requested = m.starts_at ? new Date(m.starts_at) : new Date();
      const tvWindow = videoPremiereWindow(
        Number.isNaN(requested.getTime()) ? new Date() : requested,
        PREMIERE_TIERS[tvTier].days
      );
      const { error } = await supabase.from("fyby_tv_videos").insert({
        category: "premiere",
        title: m.title,
        description: m.description || null,
        video_url: m.video_url,
        artist_id: m.artist_id,
        track_id: m.track_id || null,
        starts_at: tvWindow.startsAt,
        ends_at: tvWindow.endsAt,
        tier: tvTier,
        amount_cents: session.amount_total ?? 0,
        stripe_session_id: session.id,
      });

      if (error && error.code !== "23505") {
        console.error("Failed to record video premiere:", error.message);
        return NextResponse.json({ error: "Database error" }, { status: 500 });
      }

      return NextResponse.json({ received: true });
    }

    // A one-time monetary gift from a fan straight to an artist (see
    // app/actions/superfan.ts's startGiftCheckout). Handled up here with the
    // two branches above because it carries neither track_id nor album_id —
    // but unlike them it's a real fan payment that owes the artist money, so
    // it takes the same 20% platform cut and the same Stripe transfer as a
    // track sale rather than staying in the platform's balance.
    // Beat & sync license sale (app/actions/licensing.ts's
    // startLicenseCheckout). Like a gift it has no `purchases` row; unlike a
    // gift it is tied to a track, so the track's contributors are paid their
    // split of the artist's share exactly as on a normal sale.
    if (session.metadata?.type === "license") {
      const m: Record<string, string> = session.metadata ?? {};
      const licensePaymentIntentId =
        typeof session.payment_intent === "string" ? session.payment_intent : null;
      const licenseAmountCents = Number(m.amount_cents);
      const licenseTier = m.tier;

      if (!m.track_id || !m.artist_id || !m.buyer_id || !isLicenseTier(licenseTier) || !licenseAmountCents) {
        console.error("License webhook missing expected metadata:", session.metadata);
        return NextResponse.json({ error: "Missing metadata" }, { status: 400 });
      }

      const supabase = createServiceRoleClient();

      // Redelivery guard, before any money moves -- same as the gift branch.
      if (licensePaymentIntentId) {
        const { data: existingLicense } = await supabase
          .from("license_purchases")
          .select("id")
          .eq("stripe_payment_intent_id", licensePaymentIntentId)
          .limit(1);
        if (existingLicense && existingLicense.length > 0) {
          return NextResponse.json({ received: true, note: "already processed" });
        }
      }

      // The split the buyer agreed to was snapshotted at checkout (plan and
      // Fyby Day), so recompute it from that snapshot rather than the
      // artist's plan today.
      const licensePlan = planOf(m.plan);
      const licenseFybyDay = m.fyby_day === "true";
      const licensePlatformFeeCents = commissionCents(licenseAmountCents, licensePlan, { fybyDay: licenseFybyDay });
      const licenseArtistPayoutCents = payoutCents(licenseAmountCents, licensePlan, { fybyDay: licenseFybyDay });

      const { data: insertedLicense, error: licenseError } = await supabase
        .from("license_purchases")
        .insert({
          track_id: m.track_id,
          artist_id: m.artist_id,
          buyer_id: m.buyer_id,
          tier: licenseTier,
          licensee_name: m.licensee_name || "Unnamed licensee",
          project_description: m.project_description || null,
          buyer_email: session.customer_details?.email ?? null,
          amount_cents: licenseAmountCents,
          platform_fee_cents: licensePlatformFeeCents,
          artist_payout_cents: licenseArtistPayoutCents,
          fyby_day: licenseFybyDay,
          stripe_payment_intent_id: licensePaymentIntentId,
        })
        .select("id")
        .single();

      if (licenseError) {
        if ((licenseError as any).code === "23505") {
          return NextResponse.json({ received: true, note: "already processed" });
        }
        console.error("Failed to record license sale:", licenseError.message);
        return NextResponse.json({ error: "Database error" }, { status: 500 });
      }

      const { data: licenseArtist } = await supabase
        .from("artists")
        .select("user_id, stripe_account_id")
        .eq("id", m.artist_id)
        .single();

      const divertedCents = await payContributorsAndRecordPayouts(
        supabase,
        licensePaymentIntentId,
        m.track_id,
        insertedLicense.id,
        licenseArtistPayoutCents,
        "license_purchase_id"
      );
      const licenseArtistNetCents = licenseArtistPayoutCents - divertedCents;
      let licenseTransferId: string | null = null;

      if (!(licenseArtist as any)?.stripe_account_id) {
        console.error(
          `License ${insertedLicense.id} recorded but artist ${m.artist_id} has no connected Stripe account — pay by hand.`
        );
      } else if (licensePaymentIntentId && licenseArtistNetCents > 0) {
        try {
          const transfer = await transferArtistPayout(
            licensePaymentIntentId,
            licenseArtistNetCents,
            (licenseArtist as any).stripe_account_id,
            `license_${insertedLicense.id}`
          );
          licenseTransferId = transfer.id;
        } catch (transferError: any) {
          console.error("Failed to transfer license payout:", transferError.message);
        }
      }

      await supabase
        .from("license_purchases")
        .update({ artist_net_payout_cents: licenseArtistNetCents, stripe_transfer_id: licenseTransferId })
        .eq("id", insertedLicense.id);

      const licenseArtistUserId = (licenseArtist as any)?.user_id ?? null;
      if (licenseArtistUserId) {
        await createNotification(supabase, {
          userId: licenseArtistUserId,
          type: "license",
          title: "You sold a license!",
          body: `${LICENSE_TIERS[licenseTier].label} to ${m.licensee_name || "a buyer"} — $${(
            licenseArtistPayoutCents / 100
          ).toFixed(2)} to you${licenseFybyDay ? " (Fyby Day: 0% commission)" : ""}.`,
          link: `/licenses/${insertedLicense.id}`,
        });
      }

      return NextResponse.json({ received: true });
    }

    if (session.metadata?.type === "gift") {
      const giftArtistId = session.metadata?.artist_id ?? null;
      const giftFanId = session.metadata?.fan_id ?? null;
      const giftAmountCents = Number(session.metadata?.amount_cents);
      const giftMessage = session.metadata?.gift_message ?? null;
      const giftPaymentIntentId =
        typeof session.payment_intent === "string" ? session.payment_intent : null;

      if (!giftArtistId || !giftAmountCents) {
        console.error("Gift webhook missing expected metadata:", session.metadata);
        return NextResponse.json({ error: "Missing metadata" }, { status: 400 });
      }

      const supabase = createServiceRoleClient();

      // Same redelivery reasoning as the purchase branch below: the unique
      // stripe_payment_intent_id on gifts (supabase/schema.sql) already stops
      // a redelivered event inserting a second row, but on its own it
      // wouldn't stop a second transfer going out — so bail before touching
      // Stripe at all.
      if (giftPaymentIntentId) {
        const { data: existingGift } = await supabase
          .from("gifts")
          .select("id")
          .eq("stripe_payment_intent_id", giftPaymentIntentId)
          .limit(1);

        if (existingGift && existingGift.length > 0) {
          return NextResponse.json({ received: true, note: "already processed" });
        }
      }

      const { data: giftArtist, error: giftArtistError } = await supabase
        .from("artists")
        .select("user_id, stripe_account_id, plan")
        .eq("id", giftArtistId)
        .single();

      // Same cut as a track or album sale — a gift is ordinary artist
      // revenue, so it moves with the artist's plan rather than sitting on
      // its own rate. Looked up live rather than snapshotted at checkout
      // because, unlike an album, the split is computed once and only here.
      const giftPlan = planOf((giftArtist as any)?.plan);
      // Fyby Day is judged by when the fan opened checkout (session.created),
      // not when this event happened to arrive.
      const giftFybyDay = isFybyDay(new Date(session.created * 1000));
      const giftPlatformFeeCents = commissionCents(giftAmountCents, giftPlan, { fybyDay: giftFybyDay });
      const giftArtistPayoutCents = payoutCents(giftAmountCents, giftPlan, { fybyDay: giftFybyDay });

      const { data: insertedGift, error: giftError } = await supabase
        .from("gifts")
        .insert({
          fan_id: giftFanId,
          artist_id: giftArtistId,
          amount_cents: giftAmountCents,
          message: giftMessage,
          stripe_payment_intent_id: giftPaymentIntentId,
          platform_fee_cents: giftPlatformFeeCents,
          artist_payout_cents: giftArtistPayoutCents,
        })
        .select("id")
        .single();

      if (giftError) {
        if ((giftError as any).code === "23505") {
          return NextResponse.json({ received: true, note: "already processed" });
        }
        console.error("Failed to record gift:", giftError.message);
        return NextResponse.json({ error: "Database error" }, { status: 500 });
      }

      const giftArtistStripeAccountId = (giftArtist as any)?.stripe_account_id;
      const giftArtistUserId = (giftArtist as any)?.user_id ?? null;

      if (giftArtistError || !giftArtistStripeAccountId) {
        // Same judgment call as the track branch below: the gift is already
        // recorded and a Stripe retry can't fix a missing connected account,
        // so log it loudly for a manual payout instead of 500'ing into a
        // redelivery loop.
        console.error(
          "No connected Stripe account found for this gift's artist — gift recorded but artist was not paid:",
          giftArtistError?.message ?? `artist ${giftArtistId} has no linked stripe_account_id`
        );
      } else if (giftPaymentIntentId && giftArtistPayoutCents > 0) {
        try {
          const transfer = await transferArtistPayout(
            giftPaymentIntentId,
            giftArtistPayoutCents,
            giftArtistStripeAccountId,
            `gift_${giftArtistId}`
          );
          await supabase
            .from("gifts")
            .update({ stripe_transfer_id: transfer.id })
            .eq("id", insertedGift.id);
        } catch (transferError: any) {
          console.error("Failed to transfer gift payout:", transferError.message);
        }
      }

      if (giftArtistUserId) {
        await createNotification(supabase, {
          userId: giftArtistUserId,
          type: "gift",
          title: "You received a gift!",
          body: `$${(giftArtistPayoutCents / 100).toFixed(2)} from a fan.${
            giftMessage ? ` They said: "${giftMessage}"` : ""
          }`,
          link: "/dashboard",
        });
      }

      return NextResponse.json({ received: true });
    }

    const trackId = session.metadata?.track_id ?? null;
    const albumId = session.metadata?.album_id ?? null;
    const fanId = session.metadata?.fan_id ?? null;
    const amountCents = session.metadata?.amount_cents;
    // The artist's plan as it stood when the fan paid, snapshotted into the
    // session by app/actions/checkout.ts / lib/checkoutSession.ts. Read back
    // rather than looked up fresh so an album's per-track split uses the same
    // rate its total was built from, even if the artist changed plan in
    // between. A session created before plans shipped has none, and falls
    // back to Free -- the rate every one of those was actually charged at.
    const purchasePlan = planOf(session.metadata?.plan);
    // Lowercased so it matches the (lowercase) email on an account made later.
    const buyerEmail = session.customer_details?.email?.trim().toLowerCase() ?? null;
    const buyerPhone = session.customer_details?.phone ?? null;
    const paymentIntentId =
      typeof session.payment_intent === "string" ? session.payment_intent : null;

    // Gift purchase (app/artists/[id]/BuyTrackForm.tsx's "this is a gift"
    // toggle) — single-track only for now, not albums. When set, the
    // purchase row below gets fan_id: null and a claim token instead of the
    // buyer's own fan_id, so the recipient (not the buyer) is who ends up
    // able to stream it, once they claim it at /gift/[token].
    const isGift = session.metadata?.is_gift === "true";
    const giftRecipientEmail = session.metadata?.gift_recipient_email ?? null;
    const referredByFanId = session.metadata?.referred_by_fan_id ?? null;

    if ((!trackId && !albumId) || !amountCents) {
      console.error("Webhook missing expected metadata:", session.metadata);
      return NextResponse.json({ error: "Missing metadata" }, { status: 400 });
    }

    const supabase = createServiceRoleClient();

    // Stripe can and does redeliver the same event more than once (retries,
    // duplicate delivery). Without a check here, a redelivery would insert
    // purchase row(s) for the same payment AND run the transfer below a
    // second time — double-paying the artist out of the platform's Stripe
    // balance. Guard on the payment intent id before doing anything else —
    // an album purchase inserts multiple rows sharing one payment_intent_id
    // (see the composite unique index in supabase/schema.sql), so this only
    // needs to find ANY row for that intent, not a specific track's row.
    if (paymentIntentId) {
      const { data: existing } = await supabase
        .from("purchases")
        .select("id")
        .eq("stripe_payment_intent_id", paymentIntentId)
        .limit(1);

      if (existing && existing.length > 0) {
        return NextResponse.json({ received: true, note: "already processed" });
      }
    }

    if (albumId) {
      // ---- Album purchase: one purchases row per track, revenue split
      // proportional to each track's own price_cents, one combined Stripe
      // transfer for the whole album's artist payout. ----
      const { data: album, error: albumError } = await supabase
        .from("albums")
        .select("id, title, artists ( id, user_id, stripe_account_id )")
        .eq("id", albumId)
        .single();

      if (albumError || !album) {
        console.error("Webhook album lookup failed:", albumError?.message ?? `album ${albumId} not found`);
        return NextResponse.json({ error: "Album not found" }, { status: 400 });
      }

      const { data: albumTrackRows, error: tracksError } = await supabase
        .from("album_tracks")
        .select("track_id, tracks ( price_cents )")
        .eq("album_id", albumId)
        .order("track_order", { ascending: true });

      if (tracksError || !albumTrackRows || albumTrackRows.length === 0) {
        console.error(
          "Webhook album_tracks lookup failed:",
          tracksError?.message ?? `album ${albumId} has no tracks`
        );
        return NextResponse.json({ error: "Album has no tracks" }, { status: 400 });
      }

      const trackIds = albumTrackRows.map((row) => row.track_id);
      const weights = albumTrackRows.map((row) => Number((row.tracks as any)?.price_cents ?? 0));
      const amountShares = splitProportionally(Number(amountCents), weights);
      // Fyby's cut is worked out once on the whole album, then spread across
      // the tracks. Rounding it track by track drifted a few cents from the
      // split the album was sold at (a $17 album paid $16.12, not $16.15).
      const albumFybyDay = session.metadata?.fyby_day === "true";
      const feeShares = splitFeeAcross(
        commissionCents(Number(amountCents), purchasePlan, { fybyDay: albumFybyDay }),
        amountShares
      );

      const rows = trackIds.map((id, i) => {
        const rowAmountCents = amountShares[i];
        const rowPlatformFeeCents = feeShares[i];
        const rowArtistPayoutCents = rowAmountCents - rowPlatformFeeCents;
        return {
          track_id: id,
          album_id: albumId,
          fan_id: fanId,
          buyer_email: buyerEmail,
          buyer_phone: buyerPhone,
          amount_cents: rowAmountCents,
          platform_fee_cents: rowPlatformFeeCents,
          artist_payout_cents: rowArtistPayoutCents,
          stripe_payment_intent_id: paymentIntentId,
          status: "complete" as const,
        };
      });

      const { data: insertedPurchases, error: insertError } = await supabase
        .from("purchases")
        .insert(rows)
        .select("id, track_id, artist_payout_cents");

      if (insertError) {
        // A unique-violation here (code 23505) means we lost a race against
        // another delivery of the same event between the check above and
        // this insert — that's still "already processed", not a real
        // failure, so don't 500 (which would just trigger yet another retry).
        if ((insertError as any).code === "23505") {
          return NextResponse.json({ received: true, note: "already processed" });
        }
        console.error("Failed to record album purchase:", insertError.message);
        return NextResponse.json({ error: "Database error" }, { status: 500 });
      }

      // Contributor royalty split, per track — pays any Stripe-onboarded
      // contributor directly, bookkeeps the rest. Best-effort: log and move
      // on. Tracked per-purchase-row so each row's own net (gross minus what
      // was diverted for that specific track) can be stored below — an
      // album's tracks don't necessarily have the same contributors.
      const divertedByPurchase = new Map<string, number>();
      let totalDivertedCents = 0;
      try {
        for (const purchase of insertedPurchases ?? []) {
          const diverted = await payContributorsAndRecordPayouts(
            supabase,
            paymentIntentId,
            purchase.track_id,
            purchase.id,
            purchase.artist_payout_cents
          );
          divertedByPurchase.set(purchase.id, diverted);
          totalDivertedCents += diverted;
        }
      } catch (contributorErr: any) {
        console.error("Contributor payout lookup failed:", contributorErr.message);
      }

      const artistStripeAccountId = (album as any).artists?.stripe_account_id;
      const artistUserId = (album as any).artists?.user_id ?? null;
      const totalArtistPayoutCents = (insertedPurchases ?? []).reduce(
        (sum, p) => sum + p.artist_payout_cents,
        0
      );
      const totalArtistNetPayoutCents = totalArtistPayoutCents - totalDivertedCents;

      if (!artistStripeAccountId) {
        console.error(
          "No connected Stripe account found for this album's artist — purchase recorded but artist was not paid:",
          `album ${albumId} has no linked stripe_account_id`
        );
      } else if (paymentIntentId && totalArtistNetPayoutCents > 0) {
        try {
          const transfer = await transferArtistPayout(
            paymentIntentId,
            totalArtistNetPayoutCents,
            artistStripeAccountId,
            albumId
          );
          for (const purchase of insertedPurchases ?? []) {
            const net = purchase.artist_payout_cents - (divertedByPurchase.get(purchase.id) ?? 0);
            await supabase
              .from("purchases")
              .update({ stripe_transfer_id: transfer.id, artist_net_payout_cents: net })
              .eq("id", purchase.id);
          }
        } catch (transferError: any) {
          console.error("Failed to transfer artist payout:", transferError.message);
        }
      }

      // Bought without an account: email them the way back to their music.
      if (!fanId && buyerEmail) {
        await emailGuestTheirMusic(supabase, session.id, buyerEmail, artistUserId, {
          title: (album as any).title ?? "your album",
          isAlbum: true,
          releaseAt: null,
        });
      }

      if (artistUserId) {
        await createNotification(supabase, {
          userId: artistUserId,
          type: "sale",
          title: `New sale: ${(album as any).title ?? "an album"}`,
          body: `$${(totalArtistPayoutCents / 100).toFixed(2)} from a fan.`,
          link: "/dashboard/catalog",
        });
        await emailArtistAboutSale(
          supabase,
          artistUserId,
          (album as any).title ?? "your album",
          true,
          totalArtistPayoutCents
        );
      }

      return NextResponse.json({ received: true });
    }

    // ---- Single-track purchase (unchanged from before albums existed). ----
    const platformFeeCents = session.metadata?.platform_fee_cents;
    const artistPayoutCents = session.metadata?.artist_payout_cents;

    if (!platformFeeCents || !artistPayoutCents) {
      console.error("Webhook missing expected metadata:", session.metadata);
      return NextResponse.json({ error: "Missing metadata" }, { status: 400 });
    }

    // A gift's claim token — generated up front so it can go straight into
    // the insert below, rather than a separate update after the fact.
    const giftClaimToken = isGift && giftRecipientEmail ? randomUUID() : null;

    const { data: insertedPurchase, error } = await supabase
      .from("purchases")
      .insert({
        track_id: trackId,
        // Null for a guest who bought without an account; signing up later
        // with the same email claims it (app/actions/auth.ts).
        // For a gift, deliberately left null instead of the buyer's own
        // fan_id: the buyer paid, but shouldn't get streaming access to a
        // track they bought for someone else. The recipient's own fan_id
        // gets set once they claim it (see app/gift/[token]/page.tsx and
        // app/actions/giftClaim.ts).
        fan_id: giftClaimToken ? null : fanId,
        buyer_email: buyerEmail,
        buyer_phone: buyerPhone,
        amount_cents: Number(amountCents),
        platform_fee_cents: Number(platformFeeCents),
        artist_payout_cents: Number(artistPayoutCents),
        stripe_payment_intent_id: paymentIntentId,
        status: "complete",
        ...(giftClaimToken
          ? { gift_recipient_email: giftRecipientEmail, gift_claim_token: giftClaimToken }
          : {}),
      })
      .select("id")
      .single();

    if (error) {
      if ((error as any).code === "23505") {
        return NextResponse.json({ received: true, note: "already processed" });
      }
      console.error("Failed to record purchase:", error.message);
      return NextResponse.json({ error: "Database error" }, { status: 500 });
    }

    let divertedCents = 0;
    try {
      divertedCents = await payContributorsAndRecordPayouts(
        supabase,
        paymentIntentId,
        trackId as string,
        insertedPurchase.id,
        Number(artistPayoutCents)
      );
    } catch (contributorErr: any) {
      console.error("Contributor payout lookup failed:", contributorErr.message);
    }

    // The purchase is recorded, but the payment itself landed entirely in
    // this platform's own Stripe balance — nothing above has paid the
    // artist their share yet. Look up the artist's connected account for
    // this track and transfer their cut over now, net of anything just paid
    // straight to a Stripe-onboarded contributor above.
    const { data: track, error: trackError } = await supabase
      .from("tracks")
      .select("title, release_at, artists ( id, user_id, stripe_account_id )")
      .eq("id", trackId)
      .single();

    const artistStripeAccountId = (track as any)?.artists?.stripe_account_id;
    const artistUserId = (track as any)?.artists?.user_id ?? null;
    const artistIdForTrack = (track as any)?.artists?.id ?? null;
    const artistNetPayoutCents = Number(artistPayoutCents) - divertedCents;

    // Referral log (no reward logic yet, per the brief) — best-effort, never
    // affects the payout below.
    if (artistIdForTrack) {
      await logPurchaseReferral(supabase, artistIdForTrack, buyerEmail, referredByFanId);
    }

    // Gift claim email — best-effort. The purchase itself is already
    // recorded above regardless of whether this send succeeds; see
    // lib/email.ts for what happens when RESEND_API_KEY isn't configured.
    if (giftClaimToken && giftRecipientEmail) {
      try {
        const siteUrl = siteOrigin();
        let artistName = "an artist";
        if (artistUserId) {
          const { data: artistProfile } = await supabase
            .from("profiles")
            .select("display_name")
            .eq("id", artistUserId)
            .maybeSingle();
          artistName = (artistProfile as any)?.display_name ?? artistName;
        }
        await sendGiftClaimEmail({
          to: giftRecipientEmail,
          trackTitle: (track as any)?.title ?? "a track",
          artistName,
          claimUrl: `${siteUrl}/gift/${giftClaimToken}`,
        });
      } catch (emailErr: any) {
        console.error("Failed to send gift claim email:", emailErr.message);
      }
    }

    // Bought without an account: email them the way back to their music.
    if (!fanId && !isGift && buyerEmail) {
      await emailGuestTheirMusic(supabase, session.id, buyerEmail, artistUserId, {
        title: (track as any)?.title ?? "your song",
        isAlbum: false,
        releaseAt: (track as any)?.release_at ?? null,
      });
    }

    if (trackError || !artistStripeAccountId) {
      // Don't fail the webhook over this — the purchase is already
      // recorded, and Stripe would just retry redelivery (risking a
      // duplicate purchase row) for a problem a retry can't fix anyway.
      // Log it loudly so the payout can be investigated/sent manually.
      console.error(
        "No connected Stripe account found for this track's artist — purchase recorded but artist was not paid:",
        trackError?.message ?? `track ${trackId} has no linked stripe_account_id`
      );
    } else if (paymentIntentId && artistNetPayoutCents > 0) {
      try {
        const transfer = await transferArtistPayout(
          paymentIntentId,
          artistNetPayoutCents,
          artistStripeAccountId,
          trackId as string
        );
        await supabase
          .from("purchases")
          .update({ stripe_transfer_id: transfer.id, artist_net_payout_cents: artistNetPayoutCents })
          .eq("id", insertedPurchase.id);
      } catch (transferError: any) {
        // Same reasoning as above: log and move on rather than 500'ing and
        // triggering a retry that would try to insert a duplicate purchase.
        console.error("Failed to transfer artist payout:", transferError.message);
      }
    }

    if (artistUserId) {
      await createNotification(supabase, {
        userId: artistUserId,
        type: "sale",
        title: `New sale: ${(track as any)?.title ?? "a track"}`,
        body: `$${(Number(artistPayoutCents) / 100).toFixed(2)} from a fan.`,
        link: "/dashboard/catalog",
      });
      await emailArtistAboutSale(
        supabase,
        artistUserId,
        (track as any)?.title ?? "your song",
        false,
        Number(artistPayoutCents)
      );
    }

    return NextResponse.json({ received: true });
  }

  // A fan getting their money back — full refunds only get automatic
  // treatment (see the partial-refund branch below for why). Access
  // (library + /api/stream, both already gated on status='complete') drops
  // the instant the purchase row flips to 'refunded', and the artist's
  // payout is clawed back via reverseArtistPayoutsAndVoidContributors.
  //
  // Requires "charge.refunded" to be added to this webhook endpoint's
  // subscribed events in the Stripe Dashboard — it isn't sent by default.
  if (event.type === "charge.refunded") {
    const charge = event.data.object as Stripe.Charge;
    const paymentIntentId =
      typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id ?? null;

    if (!paymentIntentId) {
      return NextResponse.json({ received: true });
    }

    const supabase = createServiceRoleClient();

    // Gifts and Super Fan payouts first: they have no `purchases` row, so the
    // early return below would skip their reversal entirely. Only on a fully
    // refunded charge — a partial refund gets the same manual-review
    // treatment the purchase path gives it further down.
    if (charge.amount_refunded >= charge.amount) {
      await reverseNonPurchasePayouts(supabase, paymentIntentId);
    }

    // Merch orders have no `purchases` row either. reverseMerchOrders
    // skips (and logs) a partial refund itself.
    await reverseMerchOrders(supabase, paymentIntentId, {
      refundedCents: charge.amount_refunded,
      reason: "refund",
    });

    // Vendor print-on-demand orders: same treatment (reverse payout + stop
    // the Printful print on a full refund).
    await reverseVendorPodOrders(supabase, paymentIntentId, {
      refundedCents: charge.amount_refunded,
      reason: "refund",
    });

    const { data: purchases } = await supabase
      .from("purchases")
      .select(
        "id, status, amount_cents, artist_payout_cents, artist_net_payout_cents, stripe_transfer_id, tracks ( artists ( user_id ) )"
      )
      .eq("stripe_payment_intent_id", paymentIntentId);

    if (!purchases || purchases.length === 0) {
      return NextResponse.json({ received: true });
    }

    const totalPurchasedCents = purchases.reduce((sum, p) => sum + (p.amount_cents ?? 0), 0);
    const isFullRefund = charge.amount_refunded >= totalPurchasedCents;

    if (!isFullRefund) {
      // A partial refund doesn't cleanly map onto "which track(s) in this
      // album lost access" and a fan given a partial goodwill refund
      // usually still keeps what they bought — flagged for manual review
      // rather than guessing which access/payout to revoke.
      console.error(
        `Partial refund on payment_intent ${paymentIntentId} (${charge.amount_refunded} of ${totalPurchasedCents} cents) — needs manual review, no automatic access/payout changes made.`
      );
      return NextResponse.json({ received: true, note: "partial refund flagged for manual review" });
    }

    // "disputed" counts as active: a refund given while a dispute or inquiry
    // is open still has to end access and reverse the payout.
    const stillActive = purchases.filter((p) => p.status === "complete" || p.status === "disputed");
    if (stillActive.length === 0) {
      // Already handled — e.g. a dispute-lost event on this same
      // payment_intent already reversed things before this event arrived.
      return NextResponse.json({ received: true, note: "already processed" });
    }

    await supabase
      .from("purchases")
      .update({ status: "refunded" })
      .in("id", stillActive.map((p) => p.id));

    await reverseArtistPayoutsAndVoidContributors(supabase, stillActive as any);

    const artistUserId = (stillActive[0] as any)?.tracks?.artists?.user_id ?? null;
    if (artistUserId) {
      await createNotification(supabase, {
        userId: artistUserId,
        type: "refund",
        title: "A sale was refunded",
        body: `$${(charge.amount_refunded / 100).toFixed(2)} was refunded to the buyer.`,
        link: "/dashboard/catalog",
      });
    }

    return NextResponse.json({ received: true });
  }

  // A chargeback has been opened. Suspend access right away rather than
  // waiting for the outcome — this is exactly the situation where the money
  // might get pulled back out of the platform's balance, so a fan shouldn't
  // keep streaming/downloading while it's unresolved. Restored to 'complete'
  // below if the dispute is later won.
  //
  // Requires "charge.dispute.created" in this webhook's subscribed events.
  if (event.type === "charge.dispute.created") {
    const dispute = event.data.object as Stripe.Dispute;
    const paymentIntentId =
      typeof dispute.payment_intent === "string" ? dispute.payment_intent : dispute.payment_intent?.id ?? null;

    if (!paymentIntentId) {
      return NextResponse.json({ received: true });
    }

    const supabase = createServiceRoleClient();

    await setMerchDisputeStatus(supabase, paymentIntentId, true);

    // A disputed license sale is suspended the same way (lib/licensing.ts).
    await supabase
      .from("license_purchases")
      .update({ status: "disputed" })
      .eq("stripe_payment_intent_id", paymentIntentId)
      .eq("status", "complete");

    const { data: disputed } = await supabase
      .from("purchases")
      .update({ status: "disputed" })
      .eq("stripe_payment_intent_id", paymentIntentId)
      .eq("status", "complete")
      .select("tracks ( artists ( user_id ) )");

    console.error(`Dispute opened on payment_intent ${paymentIntentId} — access suspended pending resolution.`);

    const artistUserId = (disputed?.[0] as any)?.tracks?.artists?.user_id ?? null;
    if (artistUserId) {
      await createNotification(supabase, {
        userId: artistUserId,
        type: "dispute",
        title: "A chargeback was opened",
        body: `$${(dispute.amount / 100).toFixed(2)} is being disputed — access is suspended until it's resolved.`,
        link: "/dashboard/catalog",
      });
    }

    return NextResponse.json({ received: true });
  }

  // The dispute has a final outcome. Won: give access back. "warning_closed"
  // is the same: a bank inquiry that ended without becoming a chargeback, so
  // no money was ever taken. (If the buyer was refunded meanwhile, the
  // charge.refunded branch already moved the rows to 'refunded', and they're
  // left alone here.) Lost — the funds are gone for good, so this gets the
  // same refund/payout-reversal/contributor-voiding treatment as a full
  // refund above.
  //
  // Requires "charge.dispute.closed" in this webhook's subscribed events.
  if (event.type === "charge.dispute.closed") {
    const dispute = event.data.object as Stripe.Dispute;
    const paymentIntentId =
      typeof dispute.payment_intent === "string" ? dispute.payment_intent : dispute.payment_intent?.id ?? null;

    if (!paymentIntentId) {
      return NextResponse.json({ received: true });
    }

    const supabase = createServiceRoleClient();

    if (dispute.status === "won" || dispute.status === "warning_closed") {
      await setMerchDisputeStatus(supabase, paymentIntentId, false);
      await supabase
        .from("license_purchases")
        .update({ status: "complete" })
        .eq("stripe_payment_intent_id", paymentIntentId)
        .eq("status", "disputed");
      await supabase
        .from("purchases")
        .update({ status: "complete" })
        .eq("stripe_payment_intent_id", paymentIntentId)
        .eq("status", "disputed");
      return NextResponse.json({ received: true });
    }

    // Dispute lost: the money is gone from the platform's balance either way,
    // so any gift or Super Fan payout on this charge has to come back out of
    // the artist's connected account too. Same reasoning as the
    // charge.refunded branch — neither has a `purchases` row to be found by
    // the query below.
    await reverseNonPurchasePayouts(supabase, paymentIntentId);
    await reverseMerchOrders(supabase, paymentIntentId, { reason: "dispute_lost" });
    await reverseVendorPodOrders(supabase, paymentIntentId, { reason: "dispute_lost" });

    const { data: purchases } = await supabase
      .from("purchases")
      .select("id, artist_payout_cents, artist_net_payout_cents, stripe_transfer_id, tracks ( artists ( user_id ) )")
      .eq("stripe_payment_intent_id", paymentIntentId)
      .eq("status", "disputed");

    if (purchases && purchases.length > 0) {
      await supabase
        .from("purchases")
        .update({ status: "refunded" })
        .in("id", purchases.map((p) => p.id));
      await reverseArtistPayoutsAndVoidContributors(supabase, purchases as any);

      const artistUserId = (purchases[0] as any)?.tracks?.artists?.user_id ?? null;
      if (artistUserId) {
        await createNotification(supabase, {
          userId: artistUserId,
          type: "dispute",
          title: "A chargeback was lost",
          body: `$${(dispute.amount / 100).toFixed(2)} has been refunded to the buyer.`,
          link: "/dashboard/catalog",
        });
      }
    }

    return NextResponse.json({ received: true });
  }

  return NextResponse.json({ received: true });
}
