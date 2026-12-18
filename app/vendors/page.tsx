import type { Metadata } from "next";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { VENDOR_CATEGORIES, VENDOR_RATE_PERCENT, isVendorCategory, vendorCategoryLabel } from "@/lib/vendors";
import { VENDOR_FOUNDING, VENDOR_PLAN, formatPlanPrice } from "@/lib/plans";
import { pauseExpiredFoundingVendors, vendorFoundingSpotsLeft } from "@/lib/vendorFounding";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Fyby Vendors",
  description: "Photographers, caterers, DJs, clothing brands, studios and more — find the people who can make it happen.",
};

// The public Vendors page (top-bar 🛍️ icon): every live vendor, filterable
// by what they do (lib/vendors.ts VENDOR_CATEGORIES) and searchable.
export default async function VendorsPage({ searchParams }: { searchParams: { c?: string; q?: string } }) {
  const category = isVendorCategory(searchParams.c) ? searchParams.c : null;
  const q = (searchParams.q ?? "").trim().slice(0, 60);

  const [spotsLeft] = await Promise.all([vendorFoundingSpotsLeft(), pauseExpiredFoundingVendors()]);

  const supabase = createClient();
  // RLS only returns live vendors (plan active) to the public.
  let query = supabase
    .from("vendors")
    .select("id, business_name, tagline, bio, city, logo_url, categories, plan_status, is_active")
    .eq("plan_status", "active")
    .eq("is_active", true);
  if (category) query = query.contains("categories", [category]);
  if (q) {
    const term = q.replace(/[%,()*]/g, "");
    query = query.or(`business_name.ilike.%${term}%,tagline.ilike.%${term}%,city.ilike.%${term}%`);
  }
  const { data: vendors } = await query.order("created_at", { ascending: false }).limit(200);

  const ids = (vendors ?? []).map((v) => v.id);
  const { data: covers } = ids.length
    ? await supabase
        .from("vendor_products")
        .select("vendor_id, image_urls, price_cents, kind")
        .in("vendor_id", ids)
        .eq("active", true)
        .eq("frozen", false)
        .limit(600)
    : { data: [] as any[] };

  // Per-vendor preview data for the richer cards: a cover photo, the lowest
  // listed price ("from $X") and whether they offer products, services or both.
  const coverByVendor = new Map<string, string>();
  const fromPriceByVendor = new Map<string, number>();
  const offersByVendor = new Map<string, { product: boolean; service: boolean }>();
  for (const p of covers ?? []) {
    if (!coverByVendor.has(p.vendor_id) && p.image_urls?.[0]) coverByVendor.set(p.vendor_id, p.image_urls[0]);
    if (typeof p.price_cents === "number") {
      const prev = fromPriceByVendor.get(p.vendor_id);
      if (prev === undefined || p.price_cents < prev) fromPriceByVendor.set(p.vendor_id, p.price_cents);
    }
    const o = offersByVendor.get(p.vendor_id) ?? { product: false, service: false };
    if (p.kind === "service") o.service = true;
    else o.product = true;
    offersByVendor.set(p.vendor_id, o);
  }
  const fmtFrom = (cents: number) => `from $${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;

  return (
    <main className="max-w-5xl lg:max-w-6xl mx-auto px-6 lg:px-8 py-10 flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <span className="self-start font-mono text-xs tracking-widest uppercase px-3 py-1 rounded-full bg-flame text-ink font-medium">
          🛍️ Fyby Vendors
        </span>
        <h1 className="font-display text-4xl sm:text-5xl font-bold leading-tight">
          Welcome to Fyby Vendors. <span className="text-gold">Find the people who make it happen.</span>
        </h1>
        <p className="text-paper/70 max-w-2xl">
          Photographers, caterers, DJs, clothing brands, studios and more: real local businesses, right here on Fyby.
          Browse, pick what you need, and order safely through Fyby checkout.
        </p>
        <ul className="flex flex-wrap gap-x-5 gap-y-1 font-mono text-xs text-paper/60">
          <li>🔒 Secure checkout by Stripe</li>
          <li>🧾 Receipt for every order</li>
          <li>🤝 Fyby support on every order</li>
        </ul>
        <form className="flex gap-2 max-w-lg mt-1">
          {category && <input type="hidden" name="c" value={category} />}
          <input
            name="q"
            defaultValue={q}
            placeholder="Search vendors or city…"
            className="flex-1 bg-paper/5 border border-paper/20 rounded-full px-4 py-2 text-paper font-mono text-sm"
          />
          <button className="font-mono text-xs px-4 py-2 rounded-full border border-gold/40 text-gold hover:bg-gold/10">Search</button>
        </form>
      </section>

      <nav className="flex flex-wrap gap-2" aria-label="Categories">
        <Link
          href={q ? `/vendors?q=${encodeURIComponent(q)}` : "/vendors"}
          className={`font-mono text-xs px-3 py-1.5 rounded-full border ${!category ? "border-gold bg-gold/15 text-gold" : "border-paper/20 text-paper/70 hover:border-gold/50"}`}
        >
          All
        </Link>
        {VENDOR_CATEGORIES.map((c) => (
          <Link
            key={c.slug}
            href={`/vendors?c=${c.slug}${q ? `&q=${encodeURIComponent(q)}` : ""}`}
            className={`font-mono text-xs px-3 py-1.5 rounded-full border ${
              category === c.slug ? "border-gold bg-gold/15 text-gold" : "border-paper/20 text-paper/70 hover:border-gold/50"
            }`}
          >
            {c.emoji} {c.label}
          </Link>
        ))}
      </nav>

      {(vendors ?? []).length === 0 ? (
        <p className="font-mono text-sm text-paper/50">
          {category || q ? "No vendors match that yet." : "Vendors are joining now."} Are you one?{" "}
          <Link href="/signup?role=vendor" className="text-gold hover:underline">
            Become a Fyby vendor
          </Link>
          .
        </p>
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {(vendors ?? []).map((v) => {
            const offers = offersByVendor.get(v.id);
            const fromCents = fromPriceByVendor.get(v.id);
            const blurb = v.tagline || v.bio;
            return (
              <Link
                key={v.id}
                href={`/vendors/${v.id}`}
                className="border border-paper/15 rounded-xl overflow-hidden bg-paper/5 hover:border-gold/50 flex flex-col"
              >
                <div className="aspect-[16/10] bg-paper/10 relative">
                  {coverByVendor.get(v.id) && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={coverByVendor.get(v.id)} alt="" className="w-full h-full object-cover" />
                  )}
                  {typeof fromCents === "number" && (
                    <span className="absolute bottom-2 right-2 font-mono text-[11px] px-2 py-1 rounded-full bg-ink/80 text-gold">
                      {fmtFrom(fromCents)}
                    </span>
                  )}
                </div>
                <div className="p-4 flex flex-col gap-2 flex-1">
                  <div className="flex gap-3">
                    <div className="w-12 h-12 rounded-lg overflow-hidden bg-paper/10 flex-shrink-0 flex items-center justify-center">
                      {v.logo_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={v.logo_url} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <span>🛍️</span>
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="font-display text-lg truncate">{v.business_name}</p>
                      <p className="font-mono text-[11px] text-paper/50 mt-0.5 truncate">
                        {[v.city, ...(v.categories ?? []).slice(0, 2).map(vendorCategoryLabel)].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                  </div>
                  {blurb && <p className="text-paper/70 text-sm line-clamp-3">{blurb}</p>}
                  {offers && (offers.product || offers.service) && (
                    <div className="mt-auto pt-1 flex flex-wrap gap-1.5">
                      {offers.service && (
                        <span className="font-mono text-[10px] px-2 py-0.5 rounded-full border border-paper/20 text-paper/60">🗓️ Services</span>
                      )}
                      {offers.product && (
                        <span className="font-mono text-[10px] px-2 py-0.5 rounded-full border border-paper/20 text-paper/60">📦 Products</span>
                      )}
                    </div>
                  )}
                </div>
              </Link>
            );
          })}
        </div>
      )}

      <section className="grid sm:grid-cols-3 gap-4">
        {[
          { n: "1", t: "Browse", d: "Search or pick a category to find the right vendor near you." },
          { n: "2", t: "Order on Fyby", d: "Buy a product or book a service with secure Fyby checkout." },
          { n: "3", t: "Get it done", d: "Products ship to your door. For services, the vendor contacts you to schedule." },
        ].map((s) => (
          <div key={s.n} className="border border-paper/15 rounded-xl p-5 bg-paper/5">
            <p className="font-mono text-xs text-gold">STEP {s.n}</p>
            <p className="font-display text-lg mt-1">{s.t}</p>
            <p className="text-paper/70 text-sm mt-1">{s.d}</p>
          </div>
        ))}
      </section>

      <section className="border border-flame/30 bg-flame/5 rounded-2xl px-6 py-6 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl text-flame">Own a business? Sell on Fyby.</h2>
            <p className="text-paper/80 mt-1 max-w-2xl">
              Get your own storefront page, reach the Fyby music community, and get paid straight to your bank.
              Set up takes about 10 minutes, just like an artist page.
            </p>
          </div>
          <Link href="/signup?role=vendor" className="px-5 py-2.5 rounded-full bg-flame text-ink font-semibold hover:bg-gold">
            Become a vendor
          </Link>
        </div>
        <ul className="grid sm:grid-cols-2 gap-x-6 gap-y-1 font-mono text-xs text-paper/70">
          <li>✓ Your own page with logo, photos and your website link</li>
          <li>✓ Sell products (you set shipping) or book services</li>
          <li>✓ Payouts through Stripe to your bank or debit card</li>
          <li>✓ No listing, storage or fulfillment fees</li>
        </ul>
        {spotsLeft > 0 && (
          <p className="text-sm text-gold">
            {`The first ${VENDOR_FOUNDING.spots} vendors pay no monthly fee until their first sale. ${spotsLeft} free spots left.`}
          </p>
        )}
        <p className="font-mono text-[11px] text-paper/50">
          Pricing: {formatPlanPrice(VENDOR_PLAN.priceCents)}/month Vendor Pro plan + {VENDOR_RATE_PERCENT}% of each sale made
          through Fyby. Sales tax and shipping are paid by the customer.
        </p>
      </section>
    </main>
  );
}
