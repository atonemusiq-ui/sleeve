// Transactional email via Resend (resend.com). Used for exactly one thing
// right now: the "claim your gift" email sent when someone buys a track as
// a gift for a friend's email address (see the `is_gift` branch in
// app/api/webhooks/stripe/route.ts).
//
// RESEND_API_KEY is not set in every environment yet. Rather than make the
// whole webhook fail (and risk Stripe retrying a purchase that already
// recorded fine) whenever it's missing, every function here degrades to a
// loud console.error and returns { sent: false } instead of throwing. The
// purchase and its claim link/token are always saved regardless — a missing
// API key only means the recipient has to be told about their gift some
// other way (the buyer can still copy the claim link themselves from the
// success page) until the key is added.
//
// No SDK dependency: this repo has no package-manager access from this
// session to add and lock @resend/node, so this calls Resend's plain HTTPS
// API (api.resend.com/emails) directly with fetch, which every Next.js
// server runtime already has.

type SendResult = { sent: true } | { sent: false; reason: string };

const RESEND_API_URL = "https://api.resend.com/emails";

// Resend requires the from address's domain to be verified in the Resend
// dashboard before it will actually deliver. getfyby.com is the verified
// sending domain (DKIM/SPF/DMARC configured in Resend + Porkbun DNS).
const FROM_ADDRESS = "Fyby <gifts@getfyby.com>";

// Optional extras: a different from/reply-to (welcome emails come from
// hello@ rather than gifts@), and scheduledAt (ISO time) to have Resend hold
// the email and deliver it later.
type SendOptions = {
  from?: string;
  replyTo?: string;
  scheduledAt?: string;
  // content is base64.
  attachments?: { filename: string; content: string }[];
};

async function send(to: string, subject: string, html: string, options: SendOptions = {}): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    console.error(
      `[email] RESEND_API_KEY is not set — skipped sending "${subject}" to ${to}. ` +
        "Add RESEND_API_KEY in the environment to enable outgoing email."
    );
    return { sent: false, reason: "RESEND_API_KEY not configured" };
  }

  try {
    const res = await fetch(RESEND_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: options.from ?? FROM_ADDRESS,
        to,
        subject,
        html,
        ...(options.replyTo ? { reply_to: options.replyTo } : {}),
        ...(options.scheduledAt ? { scheduled_at: options.scheduledAt } : {}),
        ...(options.attachments?.length ? { attachments: options.attachments } : {}),
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      console.error(`[email] Resend API error sending "${subject}" to ${to}:`, res.status, body);
      return { sent: false, reason: `Resend API responded ${res.status}` };
    }

    return { sent: true };
  } catch (err: any) {
    console.error(`[email] Failed to send "${subject}" to ${to}:`, err.message);
    return { sent: false, reason: err.message };
  }
}

// The one email this file sends today. `claimUrl` is the fully-qualified
// /gift/[token] link (see app/gift/[token]/page.tsx) the recipient uses to
// create an account (or log in) and have the track linked to it.
export async function sendGiftClaimEmail({
  to,
  trackTitle,
  artistName,
  buyerNote,
  claimUrl,
}: {
  to: string;
  trackTitle: string;
  artistName: string;
  buyerNote?: string | null;
  claimUrl: string;
}): Promise<SendResult> {
  const html = `
    <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #16121a;">
      <h1 style="font-size: 20px; margin-bottom: 8px;">You've been sent a song 🎁</h1>
      <p style="font-size: 15px; line-height: 1.5;">
        Someone just bought <strong>${escapeHtml(trackTitle)}</strong> by
        <strong>${escapeHtml(artistName)}</strong> on Fyby and sent it to you.
      </p>
      ${
        buyerNote
          ? `<p style="font-size: 15px; line-height: 1.5; padding: 12px; background: #f4f1ea; border-radius: 8px;">"${escapeHtml(
              buyerNote
            )}"</p>`
          : ""
      }
      <p style="font-size: 15px; line-height: 1.5;">
        Claim it below — takes a minute to create a free account (or log in if you already have
        one), and the track is yours to keep and stream anytime.
      </p>
      <p style="margin: 28px 0;">
        <a
          href="${claimUrl}"
          style="display: inline-block; background: #C9A227; color: #16121a; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: 600;"
        >
          Claim your track
        </a>
      </p>
      <p style="font-size: 12px; color: #888;">
        If the button doesn't work, copy this link: ${claimUrl}
      </p>
    </div>
  `;

  return send(to, `${artistName} sent you a song on Fyby`, html);
}

// Merch Booth: sent by the Stripe webhook once a merch order is recorded.
export async function sendMerchOrderEmail({
  to,
  productTitle,
  artistName,
  variantLabel,
  quantity,
}: {
  to: string;
  productTitle: string;
  artistName: string;
  variantLabel: string;
  quantity: number;
}): Promise<SendResult> {
  const html = `
    <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #16121a;">
      <h1 style="font-size: 20px; margin-bottom: 8px;">Your order is in</h1>
      <p style="font-size: 15px; line-height: 1.5;">
        Thanks for supporting <strong>${escapeHtml(artistName)}</strong>. Your
        <strong>${escapeHtml(productTitle)}</strong> (${escapeHtml(variantLabel)}, qty ${quantity})
        is being printed just for you.
      </p>
      <p style="font-size: 15px; line-height: 1.5;">
        Printing usually takes a few business days. We'll email you a tracking link as soon as it ships.
      </p>
    </div>
  `;
  return send(to, `Your ${artistName} merch order is in`, html);
}

// Merch Booth: sent when Printful reports the package shipped.
export async function sendMerchShippedEmail({
  to,
  productTitle,
  trackingUrl,
  carrier,
}: {
  to: string;
  productTitle: string;
  trackingUrl: string | null;
  carrier: string | null;
}): Promise<SendResult> {
  const html = `
    <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #16121a;">
      <h1 style="font-size: 20px; margin-bottom: 8px;">Your merch shipped</h1>
      <p style="font-size: 15px; line-height: 1.5;">
        <strong>${escapeHtml(productTitle)}</strong> is on its way${carrier ? ` with ${escapeHtml(carrier)}` : ""}.
      </p>
      ${
        trackingUrl
          ? `<p style="margin: 28px 0;"><a href="${escapeHtml(trackingUrl)}" style="display: inline-block; background: #C9A227; color: #16121a; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: 600;">Track your package</a></p>`
          : ""
      }
    </div>
  `;
  return send(to, "Your Fyby merch is on its way", html);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// New-release email to an artist's mailing list (app/actions/upload.ts).
// Sent through Resend's batch endpoint, 100 emails per request, each with
// the fan's own unsubscribe link. Never throws.
const RESEND_BATCH_URL = "https://api.resend.com/emails/batch";

export async function sendNewReleaseEmails({
  fans,
  artistName,
  trackTitle,
  coverUrl,
  songUrl,
  siteUrl,
  isPreorder,
  kind = "song",
}: {
  fans: { email: string; unsubscribeToken: string }[];
  artistName: string;
  trackTitle: string;
  coverUrl: string | null;
  songUrl: string;
  siteUrl: string;
  isPreorder: boolean;
  // "album": one email for a whole album upload (app/actions/upload.ts's
  // finishAlbumUpload) instead of one per song.
  kind?: "song" | "album";
}): Promise<{ sent: number; failed: number }> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.error("[email] RESEND_API_KEY is not set — skipped new-release emails.");
    return { sent: 0, failed: fans.length };
  }

  const subject = isPreorder
    ? `${artistName} has a new ${kind} coming — pre-order "${trackTitle}"`
    : kind === "album"
      ? `New album from ${artistName}: "${trackTitle}"`
      : `New from ${artistName}: "${trackTitle}"`;

  function html(unsubscribeUrl: string) {
    return `
    <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #16121a;">
      ${coverUrl ? `<img src="${coverUrl}" alt="" width="240" height="240" style="border-radius: 10px; display: block; margin: 0 auto 20px;" />` : ""}
      <h1 style="font-size: 20px; margin-bottom: 8px; text-align: center;">${escapeHtml(trackTitle)}</h1>
      <p style="font-size: 15px; line-height: 1.5; text-align: center;">
        ${isPreorder ? `A new ${kind} is on the way from` : `A new ${kind} just dropped from`}
        <strong>${escapeHtml(artistName)}</strong>.
        ${isPreorder ? "Pre-order it now and it's yours on release day." : "Hear a snippet and grab it on Fyby."}
      </p>
      <p style="margin: 28px 0; text-align: center;">
        <a href="${songUrl}" style="display: inline-block; background: #C9A227; color: #16121a; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: 600;">
          ${isPreorder ? `Pre-order the ${kind}` : "Listen now"}
        </a>
      </p>
      <p style="font-size: 12px; color: #888; text-align: center;">
        You're getting this because you joined ${escapeHtml(artistName)}'s mailing list on Fyby.<br />
        <a href="${unsubscribeUrl}" style="color: #888;">Unsubscribe</a>
      </p>
    </div>`;
  }

  let sent = 0;
  let failed = 0;
  for (let i = 0; i < fans.length; i += 100) {
    const chunk = fans.slice(i, i + 100);
    const payload = chunk.map((fan) => {
      const unsubscribeUrl = `${siteUrl}/unsubscribe/${fan.unsubscribeToken}`;
      return {
        from: `${artistName.replace(/[<>"]/g, "")} via Fyby <music@getfyby.com>`,
        to: fan.email,
        subject,
        html: html(unsubscribeUrl),
        headers: { "List-Unsubscribe": `<${unsubscribeUrl}>` },
      };
    });
    try {
      const res = await fetch(RESEND_BATCH_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) sent += chunk.length;
      else {
        failed += chunk.length;
        console.error("[email] Resend batch error:", res.status, await res.text());
      }
    } catch (err: any) {
      failed += chunk.length;
      console.error("[email] Resend batch failed:", err.message);
    }
  }
  return { sent, failed };
}

// Song / album sale: tells the artist a fan just bought their music
// (app/api/webhooks/stripe/route.ts, single-track and album branches).
// Never throws; the purchase is already recorded before this is called.
export async function sendArtistSaleEmail({
  to,
  artistName,
  itemTitle,
  isAlbum,
  earningsCents,
  dashboardUrl,
}: {
  to: string;
  artistName: string;
  itemTitle: string;
  isAlbum: boolean;
  earningsCents: number;
  dashboardUrl: string;
}): Promise<SendResult> {
  const kind = isAlbum ? "album" : "song";
  const html = `
    <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #16121a;">
      <h1 style="font-size: 20px; margin-bottom: 8px;">You just made a sale on Fyby 🎉</h1>
      <p style="font-size: 15px; line-height: 1.5;">
        Hi ${escapeHtml(artistName)}, a fan just bought your ${kind}
        <strong>${escapeHtml(itemTitle)}</strong>.
      </p>
      <p style="font-size: 15px; line-height: 1.5;">
        Your share of this sale: <strong>$${(earningsCents / 100).toFixed(2)}</strong>.
        It's paid to the bank or debit card you connected under Payouts in your dashboard.
      </p>
      <p style="margin: 28px 0;">
        <a href="${dashboardUrl}" style="display: inline-block; background: #C9A227; color: #16121a; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: 600;">
          See your sales
        </a>
      </p>
      <p style="font-size: 13px; color: #555;">Keep sharing your Fyby link. Every sale goes straight to you. For You. By You.</p>
    </div>
  `;
  return send(to, `You sold "${itemTitle}" on Fyby`, html);
}

// Fyby Vendors: tells the vendor they made a sale (lib/vendorOrders.ts).
export async function sendVendorOrderEmail({
  to,
  productTitle,
  quantity,
  payoutCents,
  isService,
  buyerEmail,
  portalUrl,
}: {
  to: string;
  productTitle: string;
  quantity: number;
  payoutCents: number;
  isService: boolean;
  buyerEmail: string | null;
  portalUrl: string;
}): Promise<SendResult> {
  const html = `
    <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #16121a;">
      <h1 style="font-size: 20px; margin-bottom: 8px;">You have a new ${isService ? "booking" : "order"} 🎉</h1>
      <p style="font-size: 15px; line-height: 1.5;">
        ${quantity > 1 ? `${quantity} × ` : ""}<strong>${escapeHtml(productTitle)}</strong> was just purchased on Fyby.
        You earn <strong>$${(payoutCents / 100).toFixed(2)}</strong>, paid to your connected Stripe account.
      </p>
      <p style="font-size: 15px; line-height: 1.5;">
        ${
          isService
            ? `Reach out to your customer${buyerEmail ? ` at ${escapeHtml(buyerEmail)}` : ""} to schedule.`
            : "The shipping address is in your Vendor portal. Mark it fulfilled once it ships."
        }
      </p>
      <p style="margin: 28px 0;">
        <a href="${portalUrl}" style="display: inline-block; background: #C9A227; color: #16121a; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: 600;">
          Open your Vendor portal
        </a>
      </p>
    </div>
  `;
  return send(to, `New Fyby ${isService ? "booking" : "order"}: ${productTitle}`, html);
}

// Fyby Vendors: sent once the Vendor Pro plan is paid and the vendor goes
// live (app/api/webhooks/stripe-subscriptions/route.ts). Confirms the
// account is set up and lists anything still left to do.
export async function sendVendorLiveEmail({
  to,
  businessName,
  portalUrl,
  pageUrl,
  stripeConnected,
  profileDone,
  hasListings,
  freeRate,
}: {
  to: string;
  businessName: string;
  portalUrl: string;
  pageUrl: string;
  stripeConnected: boolean;
  profileDone: boolean;
  hasListings: boolean;
  freeRate: number;
}): Promise<SendResult> {
  const item = (done: boolean, text: string) =>
    `<li style="margin: 6px 0;">${done ? "✅" : "⬜"} ${text}</li>`;
  const allDone = stripeConnected && profileDone && hasListings;
  const html = `
    <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #16121a;">
      <img src="https://getfyby.com/apple-icon.png" alt="Fyby" width="72" height="72" style="border-radius: 14px; display: block; margin: 0 0 20px;" />
      <h1 style="font-size: 20px; margin-bottom: 8px;">Your Fyby storefront is open 🎉</h1>
      <p style="font-size: 15px; line-height: 1.5;">
        Welcome, <strong>${escapeHtml(businessName || "vendor")}</strong>! Your page is now on Fyby Vendors. You're on the
        Free plan: no monthly fee, and Fyby keeps ${freeRate}% of each sale.
      </p>
      <p style="font-size: 15px; line-height: 1.5; margin-bottom: 4px;"><strong>Your checklist</strong></p>
      <ul style="font-size: 15px; line-height: 1.4; padding-left: 4px; list-style: none; margin-top: 0;">
        ${item(stripeConnected, "Connect Stripe so you get paid")}
        ${item(profileDone, "Fill in your profile: what you do, your city and your website link")}
        ${item(hasListings, "Add your first product or service with photos")}
      </ul>
      <p style="font-size: 15px; line-height: 1.5;">
        ${
          allDone
            ? "You're all set. Customers can find you and buy from you now."
            : "Finish the unchecked steps in your Vendor portal so customers can buy from you."
        }
        Sales tax and shipping are charged to the customer at checkout.
      </p>
      <p style="margin: 28px 0;">
        <a href="${portalUrl}" style="display: inline-block; background: #C9A227; color: #16121a; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: 600;">
          Open your Vendor portal
        </a>
      </p>
      <p style="font-size: 13px; color: #555;">
        Log in at getfyby.com with the email and password you signed up with; you'll land in your Vendor portal.
        Your public page: <a href="${pageUrl}" style="color: #555;">${pageUrl}</a>
      </p>
      <p style="font-size: 15px;">The Fyby Team</p>
    </div>
  `;
  return send(to, "Your Fyby storefront is open", html, { replyTo: WELCOME_REPLY_TO });
}

// Fyby Vendors — request-then-pay bookings (lib/vendorBookings.ts,
// app/actions/vendors.ts). A fan requested a service; tell the vendor so
// they can accept (and the fan then pays) or decline.
export async function sendVendorBookingRequestEmail({
  to,
  productTitle,
  requestedDate,
  requestedTime,
  location,
  notes,
  buyerEmail,
  buyerPhone,
  portalUrl,
}: {
  to: string;
  productTitle: string;
  requestedDate: string | null;
  requestedTime: string | null;
  location: string | null;
  notes: string | null;
  buyerEmail: string;
  buyerPhone: string | null;
  portalUrl: string;
}): Promise<SendResult> {
  const row = (label: string, value: string | null) =>
    value ? `<p style="font-size: 14px; line-height: 1.5; margin: 2px 0;"><strong>${label}:</strong> ${escapeHtml(value)}</p>` : "";
  const html = `
    <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #16121a;">
      <h1 style="font-size: 20px; margin-bottom: 8px;">New booking request 🗓️</h1>
      <p style="font-size: 15px; line-height: 1.5;">
        Someone wants to book <strong>${escapeHtml(productTitle)}</strong>. Review it in your Vendor portal and
        <strong>accept</strong> (they'll get a link to pay) or <strong>decline</strong>. No one is charged until you accept and they pay.
      </p>
      ${row("Requested date", requestedDate)}
      ${row("Preferred time", requestedTime)}
      ${row("Where", location)}
      ${row("Details", notes)}
      ${row("Customer email", buyerEmail)}
      ${row("Customer phone", buyerPhone)}
      <p style="margin: 28px 0;">
        <a href="${portalUrl}" style="display: inline-block; background: #C9A227; color: #16121a; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: 600;">
          Review the request
        </a>
      </p>
    </div>
  `;
  return send(to, `New booking request: ${productTitle}`, html);
}

// Sent to the fan when the vendor accepts (with a pay link) or declines a
// booking request.
export async function sendBookingDecisionEmail({
  to,
  productTitle,
  businessName,
  accepted,
  priceCents,
  requestedDate,
  vendorMessage,
  payUrl,
}: {
  to: string;
  productTitle: string;
  businessName: string;
  accepted: boolean;
  priceCents?: number;
  requestedDate: string | null;
  vendorMessage: string | null;
  payUrl?: string;
}): Promise<SendResult> {
  const note = vendorMessage
    ? `<p style="font-size: 15px; line-height: 1.5; background: #f5f0e6; padding: 12px 14px; border-radius: 6px;"><strong>${escapeHtml(
        businessName
      )}:</strong> ${escapeHtml(vendorMessage)}</p>`
    : "";
  if (accepted) {
    const price = typeof priceCents === "number" ? `$${(priceCents / 100).toFixed(2)}` : "";
    const html = `
      <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #16121a;">
        <h1 style="font-size: 20px; margin-bottom: 8px;">Your booking was accepted ✅</h1>
        <p style="font-size: 15px; line-height: 1.5;">
          <strong>${escapeHtml(businessName)}</strong> accepted your request for <strong>${escapeHtml(productTitle)}</strong>${
            requestedDate ? ` on ${escapeHtml(requestedDate)}` : ""
          }. Pay securely through Fyby to lock it in${price ? ` — ${price}` : ""}.
        </p>
        ${note}
        <p style="margin: 28px 0;">
          <a href="${payUrl}" style="display: inline-block; background: #C9A227; color: #16121a; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: 600;">
            Pay &amp; confirm your booking
          </a>
        </p>
        <p style="font-size: 13px; color: #555;">Your card is handled by Stripe, and Fyby covers every order placed here.</p>
      </div>
    `;
    return send(to, `Accepted — pay to confirm: ${productTitle}`, html);
  }
  const html = `
    <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 480px; margin: 0 auto; color: #16121a;">
      <h1 style="font-size: 20px; margin-bottom: 8px;">Update on your booking request</h1>
      <p style="font-size: 15px; line-height: 1.5;">
        Unfortunately <strong>${escapeHtml(businessName)}</strong> can't take your request for
        <strong>${escapeHtml(productTitle)}</strong> right now. You weren't charged anything.
      </p>
      ${note}
      <p style="margin: 24px 0;">
        <a href="https://getfyby.com/vendors" style="display: inline-block; background: #C9A227; color: #16121a; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: 600;">
          Browse other Fyby vendors
        </a>
      </p>
    </div>
  `;
  return send(to, `Update on your booking: ${productTitle}`, html);
}

// ---------------------------------------------------------------------------
// Welcome emails (lib/welcomeEmails.ts decides when they go out).
//
// 1. sendWelcomeEmail -- a thank-you, right after sign-up, to every role.
// 2. sendArtistSetupGuideEmail -- artists only, scheduled a little later:
//    a walk through every section of the Artist Studio, in the order that
//    gets them paid soonest.
// ---------------------------------------------------------------------------

const WELCOME_FROM = "A-Tone at Fyby <hello@getfyby.com>";
const WELCOME_REPLY_TO = "admin@getfyby.com";

const BUTTON_STYLE =
  "display: inline-block; background: #C9A227; color: #16121a; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: 600;";
const P_STYLE = "font-size: 15px; line-height: 1.55; margin: 0 0 14px;";

function emailShell(inner: string): string {
  return `
    <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 520px; margin: 0 auto; color: #16121a;">
      ${inner}
      <p style="font-size: 13px; color: #555; margin-top: 28px;">
        Questions? Just reply to this email -- it comes straight to me.<br />
        For You. By You.<br />
        -- A-Tone, founder of Fyby
      </p>
    </div>
  `;
}

export async function sendWelcomeEmail({
  to,
  name,
  role,
  siteUrl,
}: {
  to: string;
  name: string;
  role: "artist" | "fan" | "vendor";
  siteUrl: string;
}): Promise<SendResult> {
  const hi = name ? `Hi ${escapeHtml(name)},` : "Hi,";
  let body: string;
  let cta: { label: string; href: string };

  if (role === "artist") {
    body = `
      <p style="${P_STYLE}">${hi}</p>
      <p style="${P_STYLE}">
        Thank you for joining Fyby. It means a lot. I built Fyby so artists can sell music
        straight to their fans and keep 85-95% of every sale, with producers and writers paid
        their splits automatically.
      </p>
      <p style="${P_STYLE}">
        You're in early. The first 100 artists get <strong>Founding Artist pricing</strong>,
        locked in for as long as you stay.
      </p>
      <p style="${P_STYLE}">
        Three things get you selling today:
      </p>
      <ol style="${P_STYLE} padding-left: 20px;">
        <li style="margin-bottom: 6px;"><strong>Connect your bank</strong> under Payouts, so sales reach you.</li>
        <li style="margin-bottom: 6px;"><strong>Add your photo and bio</strong>, so fans know it's you.</li>
        <li><strong>Release your first song</strong> in Your Music Library.</li>
      </ol>
      <p style="${P_STYLE}">
        I'll send you a full step-by-step guide to every part of your Artist Studio shortly.
      </p>
    `;
    cta = { label: "Open your Artist Studio", href: `${siteUrl}/dashboard` };
  } else if (role === "vendor") {
    body = `
      <p style="${P_STYLE}">${hi}</p>
      <p style="${P_STYLE}">
        Thank you for joining Fyby as a vendor. Your storefront puts your products and services
        in front of the artists and fans who use Fyby every day.
      </p>
      <p style="${P_STYLE}">
        Start by finishing your storefront profile and connecting payouts so orders reach you.
      </p>
    `;
    cta = { label: "Open your vendor storefront", href: `${siteUrl}/vendor` };
  } else {
    body = `
      <p style="${P_STYLE}">${hi}</p>
      <p style="${P_STYLE}">
        Thank you for joining Fyby. When you buy a song here, the money goes straight to the
        artist -- they keep 85-95% of every sale. That's the whole point.
      </p>
      <p style="${P_STYLE}">A few things to try:</p>
      <ul style="${P_STYLE} padding-left: 20px;">
        <li style="margin-bottom: 6px;">Browse the storefront and listen to free previews.</li>
        <li style="margin-bottom: 6px;">Buy a song and it's yours to keep in your library.</li>
        <li style="margin-bottom: 6px;">Follow artists and join their mailing lists to hear about new releases first.</li>
        <li>Send a song as a gift to a friend.</li>
      </ul>
    `;
    cta = { label: "Find music on Fyby", href: `${siteUrl}/` };
  }

  const html = emailShell(`
    <h1 style="font-size: 22px; margin: 0 0 16px;">Welcome to Fyby 🎤</h1>
    ${body}
    <p style="margin: 24px 0;"><a href="${cta.href}" style="${BUTTON_STYLE}">${cta.label}</a></p>
  `);

  return send(to, "Thank you for joining Fyby", html, { from: WELCOME_FROM, replyTo: WELCOME_REPLY_TO });
}

export async function sendArtistSetupGuideEmail({
  to,
  name,
  siteUrl,
  scheduledAt,
}: {
  to: string;
  name: string;
  siteUrl: string;
  scheduledAt?: string;
}): Promise<SendResult> {
  const studio = `${siteUrl}/dashboard`;
  const library = `${siteUrl}/dashboard/library`;
  const catalog = `${siteUrl}/dashboard/catalog`;
  const plans = `${siteUrl}/dashboard/subscription`;

  const step = (n: number, title: string, text: string, link?: { label: string; href: string }) => `
    <div style="border-left: 3px solid #C9A227; padding: 2px 0 2px 14px; margin: 0 0 20px;">
      <p style="font-size: 16px; font-weight: 700; margin: 0 0 6px;">${n}. ${title}</p>
      <p style="font-size: 14px; line-height: 1.55; margin: 0;">${text}</p>
      ${link ? `<p style="font-size: 14px; margin: 6px 0 0;"><a href="${link.href}" style="color: #8a6d12; font-weight: 600;">${link.label} &rarr;</a></p>` : ""}
    </div>
  `;

  const html = emailShell(`
    <h1 style="font-size: 22px; margin: 0 0 16px;">How to fully set up your Fyby page</h1>
    <p style="${P_STYLE}">${name ? `Hi ${escapeHtml(name)},` : "Hi,"}</p>
    <p style="${P_STYLE}">
      Here's every part of your Artist Studio, in the order that gets you paid fastest.
      Everything below is in your Studio at <a href="${studio}" style="color: #8a6d12;">getfyby.com/dashboard</a>.
      Most sections fold open when you tap their title.
    </p>

    ${step(
      1,
      "Payouts: connect your bank first",
      "Tap <strong>Payouts</strong>, then <strong>Connect bank account</strong>. Stripe walks you through it in a few minutes. Until this is done, money from your sales waits for you instead of landing in your account. When the badge says <strong>Connected</strong>, you're set. This section also shows your earnings for the year.",
      { label: "Connect payouts", href: studio }
    )}
    ${step(
      2,
      "Name, profile photo &amp; bio",
      "This is the first thing fans see on your artist page. Add a clear photo and a few lines about who you are and what your music sounds like. You can change your artist name here too."
    )}
    ${step(
      3,
      "Your Music Library: release your first song",
      "Open <strong>Your Music Library</strong> and upload a song (WAV, MP3, M4A, AIFF or FLAC, up to 50 MB). Add cover art, pick a price ($3, $4 or $5), choose a genre, and mark it Explicit if needed. Fyby makes a free 30-second preview that starts right before the hook so fans can listen before they buy. You can also group songs into albums here.",
      { label: "Release a song", href: library }
    )}
    ${step(
      4,
      "Splits: add your producers and writers",
      "In your <strong>catalog</strong>, open a song and add everyone who worked on it with their percentage. Fyby pays each person their share automatically on every sale. Nobody has to chase anybody. In the same place you can turn on <strong>beat &amp; sync licensing</strong> so creators can pay to use your song in their videos and projects, and make a <strong>share snippet</strong>: a preview link and a 30-second video for social media.",
      { label: "Open your catalog", href: catalog }
    )}
    ${step(
      5,
      "Links, tour dates &amp; mailing list",
      "Add links to your other pages, list your upcoming shows, and turn on your mailing list. Fans who sign up get an email from Fyby every time you release something new. The badge shows how many fans have signed up."
    )}
    ${step(
      6,
      "Share on social media",
      "Download your mic-branded graphic with a QR code that goes straight to your Fyby page. It's made for apps that don't let you put a clickable link in a caption. Post it everywhere your fans are."
    )}
    ${step(
      7,
      "Photo gallery",
      "Add up to 4 more photos to your artist page: live shots, studio sessions, behind the scenes."
    )}
    ${step(
      8,
      "Music video",
      "Add a music video to your artist page. It's an optional paid add-on, since video costs more to host. Pick the tier that fits."
    )}
    ${step(
      9,
      "Booking &amp; collaboration requests",
      "Fans, promoters and other artists can send you booking and collab requests from your page. They show up here, and you'll get a notification when a new one comes in."
    )}
    ${step(
      10,
      "Subscription: keep more of every sale",
      "Every artist starts on Free (Fyby keeps 15%). The Artist plan drops that to 10% and Pro drops it to 5%. As one of the first 100 artists, you get <strong>Founding Artist pricing</strong>: Artist for $4.99/month instead of $10, and Pro for $7.99/month instead of $25, locked in. And on <strong>Fyby Day</strong>, the first Friday of every month, every plan pays 0% commission.",
      { label: "See plans", href: plans }
    )}
    ${step(
      11,
      "Page visibility",
      "Your page is live by default. If you ever need to take it down for a while, you can hide it here and bring it back any time."
    )}

    <p style="${P_STYLE}">
      <strong>The quickest win:</strong> once your song is up, share your Fyby link and
      ask your biggest supporters to be your first sale. Every sale goes straight to you.
    </p>
    <p style="margin: 24px 0;"><a href="${studio}" style="${BUTTON_STYLE}">Finish setting up</a></p>
  `);

  return send(to, "Your step-by-step guide to setting up Fyby", html, {
    from: WELCOME_FROM,
    replyTo: WELCOME_REPLY_TO,
    scheduledAt,
  });
}

// Someone bought a song or album without an account. The link is their
// /success page, which hands out fresh play/download links every visit, so
// this email is how they get back to their music.
export async function sendGuestPurchaseEmail({
  to,
  itemTitle,
  artistName,
  isAlbum,
  releaseDate,
  musicUrl,
}: {
  to: string;
  itemTitle: string;
  artistName: string;
  isAlbum: boolean;
  // Set for a pre-order that isn't out yet.
  releaseDate: string | null;
  musicUrl: string;
}): Promise<SendResult> {
  const html = `
    <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 520px; margin: 0 auto; color: #16121a;">
      <img src="https://getfyby.com/apple-icon.png" alt="Fyby" width="72" height="72" style="border-radius: 14px; display: block; margin: 0 0 20px;" />
      <h1 style="font-size: 20px; margin: 0 0 10px;">${releaseDate ? "Your pre-order is in" : "Your music is ready"}</h1>
      <p style="${P_STYLE}">
        Thank you for buying <strong>${escapeHtml(itemTitle)}</strong> by <strong>${escapeHtml(artistName)}</strong>.
        ${
          releaseDate
            ? `It comes out on ${escapeHtml(releaseDate)}. Come back to this link that day to play and download it.`
            : `Play or download your ${isAlbum ? "album" : "song"} any time with the button below.`
        }
      </p>
      <p style="margin: 22px 0;"><a href="${escapeHtml(musicUrl)}" style="${BUTTON_STYLE}">${releaseDate ? "See your pre-order" : "Get your music"}</a></p>
      <p style="${P_STYLE}">Keep this email. It's your way back to your music, and the link is just for you.</p>
      <p style="${P_STYLE}">The Fyby Team</p>
    </div>
  `;
  return send(to, `Your music from Fyby: ${itemTitle.replace(/[\r\n]+/g, " ")}`, html, {
    from: "Fyby <hello@getfyby.com>",
    replyTo: WELCOME_REPLY_TO,
  });
}

// A song's video is ready (lib/songVideo): the MP4 attached, a caption to
// paste with their buy link, and a nudge to post it.
export async function sendSongVideoEmail({
  to,
  songTitle,
  albumTitle,
  caption,
  downloadUrl,
  songPageUrl,
  video,
  fileName,
}: {
  to: string;
  songTitle: string;
  // Set when this is the one email for a whole album upload.
  albumTitle: string | null;
  caption: string;
  downloadUrl: string;
  songPageUrl: string;
  video: Buffer;
  fileName: string;
}): Promise<SendResult> {
  const title = escapeHtml(songTitle);
  // Resend allows 40 MB an email, but many inboxes stop at 20-25. Base64
  // adds a third. The download button covers anything bigger.
  const attach = video.length < 12 * 1024 * 1024;
  const html = `
    <div style="font-family: -apple-system, Helvetica, Arial, sans-serif; max-width: 520px; margin: 0 auto; color: #16121a;">
      <img src="https://getfyby.com/apple-icon.png" alt="Fyby" width="72" height="72" style="border-radius: 14px; display: block; margin: 0 0 20px;" />
      <h1 style="font-size: 20px; margin: 0 0 10px;">Your video for "${title}" is ready to post 🎬</h1>
      <p style="${P_STYLE}">
        We made a 30-second video with your cover art and the best part of your song.${attach ? " It's attached to this email." : ""}
        Post it today, while the song is new.
      </p>
      <p style="margin: 22px 0;"><a href="${downloadUrl}" style="${BUTTON_STYLE}">Download the video</a></p>
      <p style="${P_STYLE}"><strong>How to post it</strong></p>
      <ol style="font-size: 15px; line-height: 1.55; margin: 0 0 14px; padding-left: 20px;">
        <li>Save the video to your phone.</li>
        <li>Post it on Instagram, TikTok, Facebook and YouTube Shorts.</li>
        <li>Paste the caption below. It has the link where fans buy your song.</li>
      </ol>
      <p style="font-size: 15px; line-height: 1.5; margin: 0 0 14px; padding: 14px 16px; background: #f5f1e8; border-radius: 8px;">${escapeHtml(caption)}</p>
      <p style="${P_STYLE}">
        Links in Instagram and TikTok captions can't be tapped, so put your song link in your bio or on a Story link sticker too.
      </p>
      ${
        albumTitle
          ? `<p style="${P_STYLE}">There's a video for every song on ${escapeHtml(albumTitle)}. <a href="${songPageUrl}" style="color: #8a6d12;">Get the rest in your catalog</a>.</p>`
          : `<p style="${P_STYLE}">You can also <a href="${songPageUrl}" style="color: #8a6d12;">find it any time in your catalog</a>.</p>`
      }
      <p style="${P_STYLE}">The Fyby Team</p>
    </div>
  `;
  return send(to, `Your video for "${songTitle.replace(/[\r\n]+/g, " ")}" is ready to post`, html, {
    from: "Fyby <hello@getfyby.com>",
    replyTo: WELCOME_REPLY_TO,
    attachments: attach ? [{ filename: fileName, content: video.toString("base64") }] : undefined,
  });
}
