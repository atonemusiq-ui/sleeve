import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { askPromoPermission } from "@/lib/promoPermission";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import CollapsibleSection from "@/app/CollapsibleSection";
import { VENDOR_FOUNDING, VENDOR_PLAN, formatPlanPrice } from "@/lib/plans";
import { formatFreeEnds, pauseExpiredFoundingVendors, vendorFoundingSpotsLeft } from "@/lib/vendorFounding";
import { VENDOR_BUYER_NOTE, VENDOR_RATE_PERCENT, formatCents } from "@/lib/vendors";
import { claimFreeVendorSpot, startVendorPlanCheckout, openVendorStorefront } from "@/app/actions/vendors";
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
// listings with photos, the required Vendor Pro plan, payouts and orders.
export default async function VendorPortalPage({ searchParams }: { searchParams?: { plan?: string } }) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/vendor")}`);

  await pauseExpiredFoundingVendors();
  const admin = createServiceRoleClient();
  let { data: vendor } = await admin
    .from("vendors")
    .select("id, business_name, tagline, bio, logo_url, website_url, city, categories, stripe_account_id, plan_status, is_active, plan_subscription_id, founding_number, free_ends_at")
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
      .select("id, business_name, tagline, bio, logo_url, website_url, city, categories, stripe_account_id, plan_status, is_active, plan_subscription_id, founding_number, free_ends_at")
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
        "id, product_title, kind, quantity, total_cents, vendor_payout_cents, buyer_email, buyer_phone, shipping_address, is_pod, tracking_url, status, created_at"
      )
      .eq("vendor_id", vendor.id)
      .order("created_at", { ascending: false })
      .limit(100),
    admin
      .from("vendor_bookings")
      .select(
        "id, product_title, status, listed_price_cents, final_price_cents, requested_date, requested_time, location, notes, buyer_email, buyer_phone, vendor_payout_cents, created_at"
      )
      .eq("vendor_id", vendor.id)
      .order("created_at", { ascending: false })
      .limit(100),
  ]);

  // Founding Vendor offer (lib/vendorFounding.ts): free until the first sale.
  const onFreeOffer = vendor.founding_number !== null && !vendor.plan_subscription_id;
  const freeNow = onFreeOffer && vendor.plan_status === "active";
  const freeEnds = vendor.free_ends_at ? formatFreeEnds(vendor.free_ends_at) : null;
  const hasSold =
    (orders ?? []).length > 0 || (bookings ?? []).some((b) => b.status === "paid" || b.status === "fulfilled");
  const freeSpotsLeft =
    vendor.plan_status === "inactive" && vendor.founding_number === null && !hasSold ? await vendorFoundingSpotsLeft() : 0;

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
            {live ? "● Live on Fyby Vendors" : "○ Not live yet — finish the steps below"}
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
          ✓ Welcome to {VENDOR_PLAN.label}! Your plan is being activated — refresh in a few seconds if it still says
          not live.
        </p>
      )}

      {searchParams?.plan === "free" && freeNow && (
        <p role="status" className="font-mono text-sm text-forest border border-forest/40 bg-forest/10 rounded px-4 py-3 mb-8">
          ✓ You&apos;re a Founding Vendor. Your storefront is open, with no monthly fee until your first sale.
        </p>
      )}
      {searchParams?.plan === "unavailable" && !live && (
        <p role="alert" className="font-mono text-sm text-rust border border-rust/40 rounded px-4 py-3 mb-8">
          A free spot isn&apos;t available for this account. You can start Vendor Pro below to open your storefront.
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
          { done: vendor.plan_status === "active", label: freeSpotsLeft > 0 ? "Start free" : "Start your Vendor Pro plan", href: "#plan" },
          { done: Boolean(vendor.stripe_account_id), label: "Connect Stripe to get paid", href: "#payouts" },
          {
            done: Boolean(vendor.business_name && vendor.tagline && vendor.city && vendor.categories?.length),
            label: "Fill in your profile (name, tagline, city, what you do)",
            href: "#profile",
          },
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

      {/* Step 1: plan */}
      <section id="plan" className="border border-flame/40 rounded-lg px-6 py-5 mb-6 bg-flame/5 scroll-mt-24">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-lg text-flame">
              1. {VENDOR_PLAN.label} — {formatPlanPrice(VENDOR_PLAN.priceCents)}/month
            </h2>
            <p className="font-mono text-xs text-paper/70 mt-1 max-w-2xl">
              Required to sell and to be listed on the Vendors page and the Fyby advertising page. Fyby takes{" "}
              {VENDOR_RATE_PERCENT}% of each sale (Amazon charges $39.99/month plus up to 15%). No listing, storage or
              fulfillment fees. {VENDOR_BUYER_NOTE}
            </p>
          </div>
          {freeSpotsLeft > 0 ? (
            <div className="flex flex-col items-start sm:items-end gap-2">
              <form action={claimFreeVendorSpot}>
                <button className="font-mono text-sm px-4 py-2.5 rounded bg-flame text-ink font-semibold hover:opacity-90">
                  Start free
                </button>
              </form>
              <span className="font-mono text-[11px] text-paper/60">No card needed</span>
            </div>
          ) : freeNow ? (
            <div className="flex flex-col items-start sm:items-end gap-2">
              <span className="font-mono text-xs text-forest">
                {freeEnds ? "✓ Open" : "✓ Free until your first sale"}
              </span>
              {freeEnds && (
                <form action={startVendorPlanCheckout}>
                  <button className="font-mono text-sm px-4 py-2.5 rounded bg-flame text-ink font-semibold hover:opacity-90">
                    Start Vendor Pro
                  </button>
                </form>
              )}
            </div>
          ) : vendor.plan_status === "active" ? (
            <div className="flex flex-col items-end gap-2">
              <span className="font-mono text-xs text-forest">✓ Active</span>
              <CancelVendorPlanButton />
            </div>
          ) : (
            <form action={startVendorPlanCheckout}>
              <button className="font-mono text-sm px-4 py-2.5 rounded bg-flame text-ink font-semibold hover:opacity-90">
                {vendor.plan_status === "past_due" ? "Update payment" : "Start Vendor Pro"}
              </button>
            </form>
          )}
        </div>
        {freeSpotsLeft > 0 && (
          <p className="text-sm text-gold mt-3">
            {`The first ${VENDOR_FOUNDING.spots} vendors pay no monthly fee until their first sale. ${freeSpotsLeft} free spots left. After your first sale you have ${VENDOR_FOUNDING.graceDays} days to start Vendor Pro. We never charge you automatically.`}
          </p>
        )}
        {freeNow && !freeEnds && (
          <p className="text-sm text-gold mt-3">
            {`You pay no monthly fee until your first sale. After that you have ${VENDOR_FOUNDING.graceDays} days to start Vendor Pro. We never charge you automatically.`}
          </p>
        )}
        {freeNow && freeEnds && (
          <p className="text-sm text-gold mt-3">
            {`🎉 You made your first sale! Start Vendor Pro by ${freeEnds} to keep your storefront open.`}
          </p>
        )}
        {onFreeOffer && !freeNow && freeEnds && (
          <p className="font-mono text-xs text-rust mt-3">
            {`Your free period ended ${freeEnds}, so your storefront is paused. Start Vendor Pro to reopen it. Nothing was deleted.`}
          </p>
        )}
        {vendor.plan_status === "past_due" && (
          <p className="font-mono text-xs text-rust mt-3">Your last payment didn&apos;t go through. Update it to stay live.</p>
        )}
      </section>

      {/* Step 2: payouts */}
      <section id="payouts" className="border border-paper/15 rounded-lg px-6 py-5 mb-6 bg-paper/5 scroll-mt-24">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-lg">2. Get paid</h2>
            <p className="font-mono text-xs text-paper/60 mt-1 max-w-2xl">
              Connect Stripe so your earnings land in your bank (or a debit card, including Cash App or Chime cards).
              You get the sale price minus {VENDOR_RATE_PERCENT}%, plus the shipping the customer paid.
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
        id="profile"
        title="3. Your business profile"
        description="What you do, where you are, and your website link. Your link also appears on the Fyby advertising page."
        defaultOpen={!vendor.categories?.length}
      >
        <VendorProfileForm vendor={vendor as any} />
      </CollapsibleSection>

      <CollapsibleSection
        id="products"
        title="4. Products & services"
        description="Add photos and a price. Products ship (you set the shipping price); services are booked and you contact the customer."
        defaultOpen
      >
        <VendorProductManager vendorId={vendor.id} products={(products ?? []) as any} />
      </CollapsibleSection>

      <section className="border border-paper/15 rounded-lg px-6 py-5 mb-6 bg-paper/5">
        <h2 className="font-display text-lg">How selling on Fyby works</h2>
        <ul className="font-mono text-xs text-paper/70 mt-2 flex flex-col gap-1.5 max-w-3xl">
          <li>
            • Every sale made through Fyby: Fyby keeps {VENDOR_RATE_PERCENT}% of the item price. You get the rest plus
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

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-paper/15 rounded-lg px-4 py-3 bg-paper/5">
      <p className="font-mono text-[11px] uppercase tracking-wider text-paper/50">{label}</p>
      <p className="font-display text-2xl text-paper mt-1">{value}</p>
    </div>
  );
}
