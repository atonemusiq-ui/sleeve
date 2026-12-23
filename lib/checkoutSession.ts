import { createClient } from "@/lib/supabase/server";
import { stripe } from "@/lib/stripe/server";
import { commissionCents, isFybyDay, payoutCents, planOf } from "@/lib/plans";
import { trackNeedsCoverCredit } from "@/lib/coverCompliance";
import { siteOrigin } from "@/lib/siteUrl";

// Shown on Stripe's page, right by the Pay button, to buyers without an
// account: the email they type there is where their music goes.
export function guestCheckoutNote(item: "song" | "album") {
  return {
    custom_text: {
      submit: {
        message: `You're buying as a guest, without a Fyby account. Please enter a valid email address, because that's where we'll send your ${item}.`,
      },
    },
  };
}

export type CheckoutSessionResult = { url: string } | { error: string };

// Shared by app/actions/checkout.ts's startCheckout (the normal storefront
// Buy button, which redirect()s straight from the server action) and the
// embed widget's bounce route (app/embed/buy/[trackId]/route.ts). The embed
// route needs a plain top-level HTTP redirect rather than a client-
// intercepted server action, so a Buy click from inside an iframe on someone
// else's site can break out to the real Stripe checkout page (via a plain
// target="_top" link) instead of loading it squished inside the widget.
// Pulling the actual session-creation logic here means both paths enforce
// the same cover-compliance gate and build the same Stripe session, rather
// than maintaining two copies that could drift.
export async function createTrackCheckoutSession(
  trackId: string,
  // null for a guest buying without an account.
  userId: string | null,
  opts?: {
    // "This is a gift" toggle on the Buy form (app/artists/[id]/BuyTrackForm.tsx).
    // Carried through Stripe metadata so the webhook (app/api/webhooks/stripe/
    // route.ts) can leave the purchase's fan_id empty and email a claim link
    // to giftRecipientEmail instead of granting the buyer themselves access.
    giftRecipientEmail?: string | null;
    // The fan whose ?ref= link brought this buyer to the artist page (see
    // app/artists/[id]/page.tsx's referredByFanId) — shape-checked (a real
    // uuid, not the buyer's own id) before it ever gets here. Logged by the
    // webhook against artist_fans.referred_by_fan_id; no reward logic yet,
    // per the brief.
    referredByFanId?: string | null;
  }
): Promise<CheckoutSessionResult> {
  const supabase = createClient();

  const { data: track, error } = await supabase
    .from("tracks")
    .select("id, title, price_cents, genre, frozen, artists ( is_active, plan, profiles ( display_name ) )")
    .eq("id", trackId)
    .single();

  if (error || !track) {
    return { error: "Could not find that track." };
  }

  // A canceled artist (is_active = false — app/actions/artist.ts's
  // setArtistActive) shouldn't be buyable anywhere, including a stale embed
  // widget or a bookmarked artist link a fan still has lying around, even
  // though the storefront/artist-page queries already keep it from being
  // discoverable in the first place.
  if ((track as any).artists?.is_active !== true) {
    return { error: "This track isn't available for purchase right now." };
  }

  // Same idea for a track an admin froze for a policy violation
  // (app/admin/moderation/page.tsx's freezeTrack) — the artist stays active,
  // just this one track is off-limits.
  if (track.frozen) {
    return { error: "This track is no longer available for purchase." };
  }

  // Cover songs owe the original songwriter/producer a royalty — see
  // lib/coverCompliance.ts — and can't be sold until the artist has credited
  // them as a contributor. Checked here, before a Stripe session (and any
  // money) exists, rather than after payment.
  if (await trackNeedsCoverCredit(track.id, track.genre)) {
    return {
      error:
        "This cover can't be purchased yet — the artist still needs to credit the original songwriter/producer before it can go on sale.",
    };
  }

  const artistName = (track as any).artists?.profiles?.display_name ?? "Unknown artist";

  const amountCents = track.price_cents;
  // The cut this artist's plan earns them (lib/plans.ts). Snapshotted into
  // the session metadata below so the webhook records the split the fan
  // actually agreed to, even if the artist changes plan before it arrives.
  const plan = planOf((track as any).artists?.plan);
  // Fyby Day (lib/plans.ts): 0% cut, decided now -- at checkout -- and
  // snapshotted below, so a fan who pays at 11:59pm still gets the day's deal.
  const fybyDay = isFybyDay();
  const platformFeeCents = commissionCents(amountCents, plan, { fybyDay });
  const artistPayoutCents = payoutCents(amountCents, plan, { fybyDay });

  const siteUrl = siteOrigin();

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    ...(userId ? {} : guestCheckoutNote("song")),
    // Collects sales tax on top of the listed price wherever the platform
    // has Stripe Tax registrations configured — requires Stripe Tax to be
    // turned on for this Stripe account first (Dashboard: Settings ->
    // Tax), with at least one registration added, or session creation fails
    // outright. billing_address_collection gives Stripe a real address to
    // calculate tax from for a purely digital good (no shipping address to
    // fall back on). tax_behavior: "exclusive" means amountCents (and this
    // app's platform-fee/artist-payout split, computed from it) stays the
    // pre-tax price — the tax Stripe adds rides on top of the charge, not
    // out of it.
        // TEMP: disabled until the Stripe account has a valid tax origin address
        // (dashboard.stripe.com/test/settings/tax) -- Fyby team, flip back to
        // true once that's set.
        automatic_tax: { enabled: false },
    billing_address_collection: "required",
    line_items: [
      {
        price_data: {
          currency: "usd",
          unit_amount: amountCents,
          tax_behavior: "exclusive",
          product_data: {
            name: track.title,
            description: `by ${artistName}`,
          },
        },
        quantity: 1,
      },
    ],
    success_url: `${siteUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl}/`,
    metadata: {
      track_id: track.id,
      ...(userId ? { fan_id: userId } : {}),
      amount_cents: String(amountCents),
      platform_fee_cents: String(platformFeeCents),
      artist_payout_cents: String(artistPayoutCents),
      plan,
      ...(fybyDay ? { fyby_day: "true" } : {}),
      ...(opts?.giftRecipientEmail
        ? { is_gift: "true", gift_recipient_email: opts.giftRecipientEmail }
        : {}),
      ...(opts?.referredByFanId ? { referred_by_fan_id: opts.referredByFanId } : {}),
    },
  });

  if (!session.url) {
    return { error: "Stripe did not return a checkout URL." };
  }

  return { url: session.url };
}
