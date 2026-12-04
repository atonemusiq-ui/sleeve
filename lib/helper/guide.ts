// The Fyby help guide: everything the Ask Fyby helper (app/HelperWidget.tsx,
// app/api/helper/route.ts) is allowed to know about the app. The helper
// answers ONLY from this text, so when a price, rule or page changes, update
// it here too -- a fact missing from this file is a question the helper will
// hand to a person instead of guessing.
//
// Sections for features that aren't live yet (lib/phases.ts) are left out,
// so the helper never tells someone about a page they can't open.
import { PLANS, FOUNDING, formatPlanPrice, VENDOR_PLAN } from "@/lib/plans";
import type { Feature } from "@/lib/phases";

export function buildGuide(features: Record<Feature, boolean>): string {
  const plan = (p: keyof typeof PLANS) =>
    `${PLANS[p].label}: ${p === "free" ? "free" : formatPlanPrice(PLANS[p].priceCents) + "/month"}, Fyby keeps ${
      PLANS[p].rateBps / 100
    }% of each sale`;

  const sections: string[] = [
    `ABOUT FYBY
Fyby ("For You. By You.") is a direct-to-fan music store at getfyby.com. Independent artists upload songs and sell them straight to fans, and artists keep the large majority of every sale. There are two kinds of accounts: artists (sell music) and fans (buy and collect music).`,

    `SIGNING UP AND LOGGING IN
- Sign up at /signup and choose artist or fan.
- After signing up, Fyby emails a code to confirm the email address. Enter it on the verify page. Didn't get it? Check spam, then use "resend code" on the verify page.
- Forgot your password: use "Forgot password" on /login to get a reset email.`,

    `ARTIST STUDIO (the artist dashboard at /dashboard)
Sections: Your Music Library, Subscription, Payouts, Name/profile photo/bio, Links/tour dates/mailing list, Share on social media, Photo gallery (up to 4 photos), Music video, Booking & collaboration requests, Page visibility.`,

    `GETTING AN ARTIST PAGE READY (the setup steps)
1. Create your account and confirm your email.
2. Add a profile photo (Artist Studio > "Name, profile photo & bio").
3. Write a short bio (same section).
4. Connect payouts so sale money can reach you (Artist Studio > Payouts > "Connect bank account").
5. Release your first song (Artist Studio > Your Music Library).`,

    `PAYOUTS (GETTING PAID)
- Payouts run through Stripe. In Artist Studio > Payouts, tap "Connect bank account" and finish Stripe's setup (identity and bank or debit card details).
- If it says "Setup incomplete", Stripe still needs something; tap "Finish Stripe setup".
- Artists are paid in days, not months.
- Sales made before payouts are connected are NOT lost: the money waits and is sent automatically once Stripe setup is finished.
- Payouts go to a bank account or a debit card. Fyby can't pay out to a Cash App, Venmo, PayPal, Apple Pay or Google Pay balance directly, but a debit card from an app like Cash App or Chime can be added in Stripe.
- The Payouts section shows this year's earnings from track and album sales.`,

    `RELEASING A SONG (Artist Studio > Your Music Library)
- Upload the audio file and cover art, then add the title and price. Single songs sell for $3, $4 or $5.
- Optional: genre, subgenre, lyrics, mood, explicit label, preview start time.
- AI disclosure is required on every song: "No — fully human-made", "AI-Assisted", or "Fully AI-Generated". The two AI answers show a label on the storefront.
- You must confirm you own the rights to the recording (and, if AI tools were used, that the release follows those tools' terms).
- Albums: group songs into an album with its own price between $1 and $100.
- Cover songs (genre "Covers") must credit the original songwriter/producer as a contributor before they can be sold.`,

    `CONTRIBUTORS AND SPLITS
- On each track you can add contributors (co-writers, producers, players) with name, email, phone, publishing info and a percentage.
- A contributor's percentage is a share of the ARTIST'S payout from each sale (not of the full price). The artist keeps whatever is left.
- All contributors on one track together can't add up to more than 100%.
- Each contributor needs to set up their own payouts: on the track, use "Copy payout link" next to the contributor and send them that link. Once they finish, they're paid automatically on every sale. Their share waits for them until then.`,

    `PLANS AND FEES (Artist Studio > Subscription)
- ${plan("free")}.
- ${plan("artist")}.
- ${plan("pro")}.
- Founding Artists (the first ${FOUNDING.spots} artists) lock in lower prices for as long as they keep the account: Artist ${formatPlanPrice(
      FOUNDING.priceCents.artist
    )}/month, Pro ${formatPlanPrice(FOUNDING.priceCents.pro)}/month. Same fees per sale as the regular plans.
- Fyby Day: on the first Friday of every month Fyby takes 0% of song, album, gift and license sales on every plan.
- Every plan can do everything an artist needs to sell; paid plans just lower Fyby's cut.`,

    `GROWING YOUR FANBASE
- Your public artist page is at /artists/<your id>; open it from "View public profile" in Artist Studio.
- "Share on social media" makes a graphic with a QR code to your page, for apps that don't allow links in captions.
- Mailing list: fans can join from your page; you can email them when you release music.
- Super Fans: fans can subscribe to an artist for $9/month.
- Fans can buy a song as a gift for someone else's email address.
- Booking: fans can send booking or collaboration requests from your page; they show in Artist Studio.
- Licensing: you can sell non-exclusive beat leases and sync licenses for your songs (covers can't be licensed).
- Music video on your page is a paid add-on with three tiers.
- Page visibility: you can hide your artist page any time without deleting anything.`,

    `FOR FANS
- Browse and buy songs and albums on the storefront and artist pages. Purchases appear in your Library (/library) to play and download.
- Payment is by card through Stripe checkout.
- You can follow artists, join their mailing lists, become a Super Fan, or send a song as a gift.`,

    `VENDORS
Businesses can sell products or services on Fyby from /vendor (the ${VENDOR_PLAN.label} plan, ${formatPlanPrice(
      VENDOR_PLAN.priceCents
    )}/month, is required to go live). Buyers pay shipping and sales tax. An artist can open a vendor storefront on the same account.`,
  ];

  if (features.vinyl) sections.push(`VINYL\nArtists can add a "Get it on Vinyl" link to a track that points to an on-demand pressing service (like elasticStage). Fans buy the record on that service's site.`);
  if (features.verified) sections.push(`VERIFIED BADGE\nArtists can apply for a "Verified Human+AI" badge for a one-time review fee. The badge is only given if the application is approved.`);
  if (features.radio) sections.push(`FYBY RADIO\nFyby Radio plays artists' music nonstop. Artists can buy a Radio Premiere to feature a new song.`);
  if (features.tv) sections.push(`FYBY TV\nFyby TV is the video player on Fyby for news, how-to videos and artist video premieres.`);
  if (features.merch)
    sections.push(`MERCH BOOTH (Artist Studio > Merch)
Artists sell shirts, hoodies, hats, totes and mugs. Items are printed only when a fan orders, so there's nothing to stock or ship. Fans pay shipping. On the Pro plan Fyby takes no merch fee; on Free and Artist, Fyby takes 25% of the artist's profit plus $0.20 per order.`);
  if (features.connect)
    sections.push(`FYBY CONNECT (/connect)
Find collaborators: producers, players, mixers, lyricists, managers, designers and more. Set up your own Connect profile at /connect/me and choose up to 5 roles.`);

  sections.push(`CONTACT
For anything the helper can't answer, or account problems, the Fyby team can be reached at admin@getfyby.com (or tap "Talk to a person" in the helper).`);

  return sections.join("\n\n");
}
