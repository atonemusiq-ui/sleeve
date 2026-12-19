import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { askPromoPermission } from "@/lib/promoPermission";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import CollapsibleSection from "@/app/CollapsibleSection";
import {
  VENDOR_PLANS,
  VENDOR_PRO_BREAK_EVEN_CENTS,
  formatWholeDollars,
  vendorRatePercent,
  vendorTier,
} from "@/lib/plans";
import { stripe } from "@/lib/stripe/server";
import { VENDOR_BUYER_NOTE, formatCents } from "@/lib/vendors";
import { startVendorPlanCheckout, openVendorStorefront } from "@/app/actions/vendors";
import { connectVendorStripeAccount } from "@/app/actions/stripe-connect";
import { settleOwedToVendor } from "@/lib/stripe/owed";
import { payoutsReady } from "@/lib/stripe/accountStatus";
import VendorProfileForm from "./VendorProfileForm";
import VendorProductManager from "./VendorProductManager";
import VendorOrders from "./VendorOrders";
import VendorBookings from "./VendorBookings";
import CancelVendorPlanButton from "./CancelVendorPlanButton";

export const dynamic = "force-dynamic";

// The Vendor portal (Fyby Vendors, lib/vendors.ts): the merchant's version
// of the artist dashboard. Same layout and sign-in, no music upload: a
// profile with what they do and their website link, product/service
// listings with photos, payouts, orders and their plan (Free or Vendor Pro).
export default async function VendorPortalPage({ searchParams }: { searchParams?: { plan?: string } }) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/vendor")}`);

  const admin = createServiceRoleClient();
  let { data: vendor } = await admin
    .from("vendors")
    .select("id, business_name, tagline, bio, logo_url, website_url, city, categories, stripe_account_id, plan_status, plan_subscription_id, is_active")
    .eq("user_id", user.id)
    .maybeSingle();

  if (!vendor) {
    const { data: profile } = await admin.from("profiles").select("role, display_name").eq("id", user.id).maybeSingle();
    if (profile?.role !== "vendor") {
      // An artist or fan who hasn't opened a storefront yet. They can open
      // one linked to this same login (openVendorStorefront creates the
      // vendors row), so an artist can run both from one account.
      const { data: artistRow } = await admin.from("artists").select("id").eq("user_id", user.id).maybeSingle();
      return (
        <main className="max-w-xl mx-auto px-6 py-24 text-center">
          <h1 className="font-display text-3xl text-gold mb-3">Open a Vendor storefront</h1>
          <p className="text-paper/70 mb-8">
            Sell products or offer services on Fyby — photography, catering, DJ sets, gear and more — with your own
            storefront page, secure checkout and payouts to your bank.
            {artistRow ? " It links to your artist account, so you run both from this one login." : ""}
          </p>
          <form action={openVendorStorefront}>
            <button
              type="submit"
              className="font-mono text-sm px-5 py-2.5 rounded-full bg-flame text-ink font-semibold hover:bg-gold"
            >
              Open my Vendor storefront
            </button>
          </form>
          <Link href="/vendors" className="inline-block mt-5 font-mono text-xs text-paper/60 hover:text-gold">
            Browse Fyby Vendors first
          </Link>
        </main>
      );
    }
    // A vendor account created before the vendors row existed: make it now.
    const { data: created } = await admin
      .from("vendors")
      .insert({ user_id: user.id, business_name: profile.display_name ?? "" })
      .select("id, business_name, tagline, bio, logo_url, website_url, city, categories, stripe_account_id, plan_status, plan_subscription_id, is_active")
      .single();
    vendor = created;
  }
  if (!vendor) redirect("/");
  askPromoPermission(user, "/vendor");

  // Orders taken before this vendor could receive payouts are paid
  // automatically once Stripe setup is finished (lib/stripe/owed.ts).
  if (await payoutsReady(vendor.stripe_account_id)) {
    await settleOwedToVendor(vendor.id);
  }

  const [{ data: products }, { data: orders }, { data: bookings }] = await Promise.all([
    admin
      .from("vendor_products")
      .select("id, title, description, kind, price_cents, shipping_cents, image_urls, active, frozen, is_pod, pod_product_key, pod_color, design_url, created_at")
      .eq("vendor_id", vendor.id)
      .order("created_at", { ascending: false }),
    admin
      .from("vendor_orders")
      .select(
        "id, product_title, kind, quantity, total_cents, platform_fee_cents, vendor_payout_cents, buyer_email, buyer_phone, shipping_address, is_pod, tracking_url, status, created_at"
      )
      .eq("vendor_id", vendor.id)
      .order("created_at", { ascending: false })
      .limit(100),
    admin
      .from("vendor_bookings")
      .select(
        "id, product_title, status, listed_price_cents, final_price_cents, requested_date, requested_time, location, notes, buyer_email, buyer_phone, platform_fee_cents, vendor_payout_cents, paid_at, created_at"
      )
      .eq("vendor_id", vendor.id)
      .order("created_at", { ascending: false })
      .limit(100),
  ]);

  const tier = vendorTier(vendor);
  const ratePercent = vendorRatePercent(tier);

  // A Pro payment that didn't go through. Their rate stays put while Stripe
  // retries; Stripe's own invoice page is where they fix the card.
  let unpaidInvoiceUrl: string | null = null;
  if (vendor.plan_subscription_id) {
    try {
      const sub = await stripe.subscriptions.retrieve(vendor.plan_subscription_id, { expand: ["latest_invoice"] });
      const invoice = sub.latest_invoice;
      if (sub.status === "past_due" && invoice && typeof invoice !== "string") {
        unpaidInvoiceUrl = invoice.hosted_invoice_url ?? null;
      }
    } catch (err: any) {
      console.error("[vendor portal] couldn't read the Vendor Pro subscription", err?.message);
    }
  }

  // What Vendor Pro would have saved a Free vendor over the last 30 days:
  // the fees they paid, minus the same sales at the Pro rate, minus its price.
  const since = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const recentFees =
    (orders ?? [])
      .filter((o) => o.status !== "refunded" && o.status !== "print_failed" && new Date(o.created_at).getTime() > since)
      .reduce((sum, o) => sum + (o.platform_fee_cents ?? 0), 0) +
    (bookings ?? [])
      .filter((b) => b.paid_at && b.status !== "refunded" && new Date(b.paid_at).getTime() > since)
      .reduce((sum, b) => sum + (b.platform_fee_cents ?? 0), 0);
  const proWouldSaveCents =
    tier === "free"
      ? Math.round(recentFees * (1 - VENDOR_PLANS.pro.rateBps / VENDOR_PLANS.free.rateBps)) - VENDOR_PLANS.pro.priceCents
      : 0;

  const live = vendor.plan_status === "active" && vendor.is_active;
  const earnedCents = (orders ?? [])
    .filter((o) => o.status !== "refunded" && o.status !== "print_failed")
    .reduce((sum, o) => sum + (o.vendor_payout_cents ?? 0), 0);
  // "To fulfill" = the vendor's own products they ship themselves. POD orders
  // are printed & shipped by Fyby, so they're never in this count.
  const openOrders = (orders ?? []).filter((o) => o.status === "paid" && !o.is_pod).length;
  const pendingRequests = (bookings ?? []).filter((b) => b.status === "requested").length;

  return (
    <main className="max-w-5xl mx-auto px-6 py-12">
      <header className="flex flex-wrap items-end justify-between gap-4 mb-10">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.25em] text-flame">Vendor portal</p>
          <h1 className="font-display text-3xl text-gold mt-1">{vendor.business_name || "Your business"}</h1>
          <p className="font-mono text-xs text-paper/60 mt-1">
            {live ? "● Live on Fyby Vendors" : "○ Not open yet. Save your business profile below to open."}
          </p>
        </div>
        <div className="flex gap-3 font-mono text-xs">
          {live && (
            <Link href={`/vendors/${vendor.id}`} className="px-3 py-2 rounded border border-gold/40 text-gold hover:bg-gold/10">
              View my page
            </Link>
          )}
          <Link href="/accounts" className="px-3 py-2 rounded border border-paper/20 text-paper/70 hover:bg-paper/10">
            🎤 Artist page
          </Link>
          <Link href="/vendors" className="px-3 py-2 rounded border border-paper/20 text-paper/70 hover:bg-paper/10">
            🛍️ All vendors
          </Link>
        </div>
      </header>

      {searchParams?.plan === "success" && (
        <p role="status" className="font-mono text-sm text-forest border border-forest/40 bg-forest/10 rounded px-4 py-3 mb-8">
          ✓ Welcome to {VENDOR_PLANS.pro.label}! If your plan below still says Free, refresh in a few seconds.
        </p>
      )}

      <div className="grid sm:grid-cols-3 gap-3 mb-10">
        <Stat label="Listings" value={String((products ?? []).length)} />
        <Stat label="Orders to fulfill" value={String(openOrders)} />
        <Stat label="Earned" value={formatCents(earnedCents)} />
      </div>

      {/* Setup progress: the vendor version of an artist's getting-started
          steps. Each check reads the real account state. */}
      {(() => {
        const steps = [
          { done: live, label: "Save your business profile to open your storefront (free)", href: "#profile" },
          { done: Boolean(vendor.stripe_account_id), label: "Connect Stripe to get paid", href: "#payouts" },
          { done: Boolean(vendor.tagline && vendor.city), label: "Add your tagline and city", href: "#profile" },
          { done: Boolean(vendor.logo_url), label: "Upload your logo", href: "#profile" },
          { done: Boolean(vendor.website_url), label: "Add your website link", href: "#profile" },
          { done: (products ?? []).length > 0, label: "Add your first product or service", href: "#products" },
        ];
        const doneCount = steps.filter((s) => s.done).length;
        if (doneCount === steps.length) return null;
        return (
          <section className="border border-gold/30 rounded-xl px-6 py-5 mb-6 bg-gold/5">
            <div className="flex items-center justify-between gap-4">
              <h2 className="font-display text-xl text-gold">Welcome! Let&apos;s get your shop ready</h2>
              <span className="font-mono text-xs text-paper/60">
                {doneCount} of {steps.length} done
              </span>
            </div>
            <div className="h-2 rounded-full bg-paper/10 mt-3 overflow-hidden">
              <div className="h-full bg-gold" style={{ width: `${(doneCount / steps.length) * 100}%` }} />
            </div>
            <ul className="grid sm:grid-cols-2 gap-2 mt-4">
              {steps.map((s) => (
                <li key={s.label}>
                  <a href={s.href} className={`font-mono text-xs flex items-center gap-2 ${s.done ? "text-forest" : "text-paper/80 hover:text-gold"}`}>
                    <span aria-hidden>{s.done ? "✅" : "⬜"}</span>
                    {s.label}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        );
      })()}

      <CollapsibleSection
        id="profile"
        title="1. Your business profile"
        description="Save this to open your storefront. Your website link also appears on the Fyby advertising page."
        defaultOpen={!vendor.categories?.length}
      >
        <VendorProfileForm vendor={vendor as any} />
      </CollapsibleSection>

      {/* Step 2: payouts */}
      <section id="payouts" className="border border-paper/15 rounded-lg px-6 py-5 mb-6 bg-paper/5 scroll-mt-24">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-lg">2. Get paid</h2>
            <p className="font-mono text-xs text-paper/60 mt-1 max-w-2xl">
              Connect Stripe so your earnings land in your bank (or a debit card, including Cash App or Chime cards).
              You get the sale price minus {ratePercent}%, plus the shipping the customer paid.
            </p>
          </div>
          <form action={connectVendorStripeAccount}>
            <button className="font-mono text-xs px-3 py-2 rounded border border-gold/40 text-gold hover:bg-gold/10">
              {vendor.stripe_account_id ? "Update payout details" : "Connect Stripe"}
            </button>
          </form>
        </div>
        <p className={`font-mono text-xs mt-2 ${vendor.stripe_account_id ? "text-forest" : "text-paper/50"}`}>
          {vendor.stripe_account_id ? "✓ Connected" : "Not connected"}
        </p>
      </section>

      <CollapsibleSection
        id="products"
        title="3. Products & services"
        description="Add photos and a price. Products ship (you set the shipping price); services are booked and you contact the customer."
        defaultOpen
      >
        <VendorProductManager vendorId={vendor.id} tier={tier} products={(products ?? []) as any} />
      </CollapsibleSection>

      {/* Free or Vendor Pro. Nobody has to choose: everyone starts on Free. */}
      <section id="plan" className="border border-flame/40 rounded-lg px-6 py-5 mb-6 bg-flame/5 scroll-mt-24">
        <h2 className="font-display text-lg text-flame">Your plan</h2>
        <p className="font-mono text-xs text-paper/70 mt-1 max-w-2xl">
          {`Vendor Pro pays for itself once you sell more than ${formatWholeDollars(VENDOR_PRO_BREAK_EVEN_CENTS)} a month. Card processing is included on both plans, and there are no listing, storage or fulfillment fees.`}
        </p>
        {unpaidInvoiceUrl && (
          <p className="font-mono text-xs text-rust mt-3">
            <span>Your last Vendor Pro payment didn&apos;t go through.</span>{" "}
            <a href={unpaidInvoiceUrl} className="underline">
              Update your payment
            </a>
          </p>
        )}
        {proWouldSaveCents > 0 && (
          <p className="text-sm text-gold mt-3">
            {`On your last 30 days of sales, Vendor Pro would have saved you ${formatCents(proWouldSaveCents)}.`}
          </p>
        )}
        <div className="grid sm:grid-cols-2 gap-4 mt-4">
          <PlanCard
            name={VENDOR_PLANS.free.label}
            price="$0 a month"
            rate={`Fyby keeps ${vendorRatePercent("free")}% of each sale`}
            current={tier === "free"}
          />
          <PlanCard
            name={VENDOR_PLANS.pro.label}
            price={`${formatWholeDollars(VENDOR_PLANS.pro.priceCents)} a month`}
            rate={`Fyby keeps ${vendorRatePercent("pro")}% of each sale`}
            current={tier === "pro"}
          >
            {tier === "pro" ? (
              <CancelVendorPlanButton />
            ) : (
              <form action={startVendorPlanCheckout}>
                <button className="w-full font-mono text-sm px-4 py-2.5 rounded bg-flame text-ink font-semibold hover:opacity-90">
                  Switch to Vendor Pro
                </button>
              </form>
            )}
          </PlanCard>
        </div>
      </section>

      <section className="border border-paper/15 rounded-lg px-6 py-5 mb-6 bg-paper/5">
        <h2 className="font-display text-lg">How selling on Fyby works</h2>
        <ul className="font-mono text-xs text-paper/70 mt-2 flex flex-col gap-1.5 max-w-3xl">
          <li>
            • Every sale made through Fyby: Fyby keeps {ratePercent}% of the item price. You get the rest plus
            100% of the shipping the customer paid.
          </li>
          <li>• {VENDOR_BUYER_NOTE}</li>
          <li>
            • Customers who find you on Fyby should order on Fyby. That&apos;s how they get secure checkout and Fyby
            support, and how Fyby stays free of listing fees for you. Please don&apos;t move Fyby customers to outside
            payment (cash apps, invoices or your own checkout) to avoid the fee.
          </li>
          <li>
            • Your website link is there so customers can learn more about you. Orders and payments for anything listed
            on your Fyby page should go through Fyby.
          </li>
        </ul>
      </section>

      <CollapsibleSection
        id="bookings"
        title={`Booking requests${pendingRequests ? ` (${pendingRequests} new)` : ""}`}
        defaultOpen={pendingRequests > 0}
      >
        <VendorBookings bookings={(bookings ?? []) as any} />
      </CollapsibleSection>

      <CollapsibleSection id="orders" title={`Orders${openOrders ? ` (${openOrders} to fulfill)` : ""}`} defaultOpen={openOrders > 0}>
        <VendorOrders orders={(orders ?? []) as any} />
      </CollapsibleSection>
    </main>
  );
}

function PlanCard({
  name,
  price,
  rate,
  current,
  children,
}: {
  name: string;
  price: string;
  rate: string;
  current: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className={`flex flex-col rounded-lg border px-4 py-4 ${current ? "border-gold bg-gold/10" : "border-paper/20 bg-paper/5"}`}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-display text-lg">{name}</h3>
        {current && <span className="font-mono text-[11px] text-forest">✓ Your plan</span>}
      </div>
      <p className="text-paper mt-1">{price}</p>
      <p className="font-mono text-xs text-paper/70 mt-1">{rate}</p>
      {children && <div className="mt-auto pt-4">{children}</div>}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-paper/15 rounded-lg px-4 py-3 bg-paper/5">
      <p className="font-mono text-[11px] uppercase tracking-wider text-paper/50">{label}</p>
      <p className="font-display text-2xl text-paper mt-1">{value}</p>
    </div>
  );
}
