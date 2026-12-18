import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { pauseExpiredFoundingVendors } from "@/lib/vendorFounding";
import { isUuid } from "@/lib/uuid";
import { VENDOR_BUYER_NOTE, formatCents, vendorCategoryLabel } from "@/lib/vendors";
import { isMerchProductKey, variantsFor, variantPriceCents } from "@/lib/merchCatalog";
import VendorBuyForm from "./VendorBuyForm";

// Fan-facing size variants for a vendor print-on-demand item, priced off the
// vendor's base price plus Printful's per-size upcharge (same as the Merch
// Booth).
function podVariantsFor(p: any): { id: number; size: string; priceCents: number }[] | undefined {
  if (!p.is_pod || !isMerchProductKey(p.pod_product_key) || !p.pod_color) return undefined;
  const variants = variantsFor(p.pod_product_key, p.pod_color);
  if (variants.length === 0) return undefined;
  return variants.map((v) => ({
    id: v.id,
    size: v.size,
    priceCents: variantPriceCents(p.price_cents, p.pod_product_key, p.pod_color, v),
  }));
}

export const dynamic = "force-dynamic";

async function loadVendor(id: string) {
  if (!isUuid(id)) return null;
  await pauseExpiredFoundingVendors();
  const supabase = createClient();
  const { data: vendor } = await supabase
    .from("vendors")
    .select("id, user_id, business_name, tagline, bio, city, logo_url, website_url, categories, plan_status, is_active, stripe_account_id")
    .eq("id", id)
    .maybeSingle();
  if (!vendor) return null;
  const { data: products } = await supabase
    .from("vendor_products")
    .select("id, title, description, kind, price_cents, shipping_cents, image_urls, is_pod, pod_product_key, pod_color")
    .eq("vendor_id", id)
    .eq("active", true)
    .eq("frozen", false)
    .order("created_at", { ascending: false });
  // Linked artist account (same login) — powers the cross-link between an
  // artist page and their vendor storefront.
  const { data: linkedArtist } = await supabase
    .from("artists")
    .select("id, is_active, profiles ( display_name )")
    .eq("user_id", vendor.user_id)
    .maybeSingle();
  return { vendor, products: products ?? [], linkedArtist: linkedArtist as any };
}

export async function generateMetadata({ params }: { params: { id: string } }): Promise<Metadata> {
  const data = await loadVendor(params.id);
  if (!data) return { title: "Fyby Vendors" };
  const title = `${data.vendor.business_name} · Fyby Vendors`;
  const description = data.vendor.tagline ?? "Shop this vendor on Fyby.";
  const image = data.products[0]?.image_urls?.[0] ?? data.vendor.logo_url ?? undefined;
  return { title, description, openGraph: { title, description, images: image ? [image] : undefined } };
}

// One vendor's page: who they are, their link, and their listings with
// photos and a Buy / Book button each.
export default async function VendorPage({ params }: { params: { id: string } }) {
  const data = await loadVendor(params.id);
  if (!data) notFound();
  const { vendor, products, linkedArtist } = data;
  const linkedArtistName = linkedArtist?.profiles?.display_name ?? null;

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const isOwner = user?.id === vendor.user_id;
  const live = vendor.plan_status === "active" && vendor.is_active;
  const canSell = live && Boolean(vendor.stripe_account_id);

  const cover = products.find((p: any) => p.image_urls?.[0])?.image_urls?.[0] ?? null;
  const websiteHost = (() => {
    try {
      return vendor.website_url ? new URL(vendor.website_url).hostname.replace(/^www\./, "") : null;
    } catch {
      return null;
    }
  })();

  return (
    <main className="max-w-5xl lg:max-w-6xl mx-auto px-6 lg:px-8 py-8 flex flex-col gap-10">
      {isOwner && !live && (
        <p className="font-mono text-xs text-rust border border-rust/40 rounded px-4 py-3">
          Only you can see this page until your Vendor Pro plan is active.{" "}
          <Link href="/vendor" className="underline">Open your Vendor portal</Link>
        </p>
      )}

      {/* Hero: same feel as an artist page. A banner from the vendor's own
          product photo, then logo, name, what they do and where. */}
      <section className="relative rounded-2xl overflow-hidden border border-paper/15">
        <div className="h-40 sm:h-56 bg-gradient-to-br from-flame/40 via-gold/20 to-ink">
          {cover && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={cover} alt="" className="w-full h-full object-cover opacity-60" />
          )}
        </div>
        <div className="absolute inset-0 bg-gradient-to-t from-ink via-ink/40 to-transparent" aria-hidden />
        <div className="relative -mt-16 px-6 pb-6 flex flex-wrap items-end gap-5">
          <div className="w-28 h-28 rounded-2xl overflow-hidden bg-ink border-4 border-ink shadow-xl flex-shrink-0 flex items-center justify-center">
            {vendor.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={vendor.logo_url} alt="" className="w-full h-full object-cover" />
            ) : (
              <span className="text-4xl">🛍️</span>
            )}
          </div>
          <div className="flex-1 min-w-[14rem]">
            <Link href="/vendors" className="font-mono text-xs text-paper/60 hover:text-gold">
              &larr; Fyby Vendors
            </Link>
            <h1 className="font-display text-3xl sm:text-4xl font-bold text-paper mt-1">{vendor.business_name}</h1>
            {vendor.tagline && <p className="text-paper/80 mt-1">{vendor.tagline}</p>}
            <p className="font-mono text-xs text-paper/60 mt-2">
              {[vendor.city ? `📍 ${vendor.city}` : null, live ? "✓ Fyby Vendor" : null].filter(Boolean).join("  ·  ")}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {products.length > 0 && (
              <a href="#shop" className="font-mono text-sm px-4 py-2.5 rounded-full bg-gold text-ink font-semibold hover:opacity-90">
                Shop on Fyby
              </a>
            )}
            {linkedArtist?.is_active && (
              <Link
                href={`/artists/${linkedArtist.id}`}
                className="font-mono text-sm px-4 py-2.5 rounded-full border border-paper/30 text-paper/85 hover:border-gold hover:text-gold"
              >
                🎵 {linkedArtistName ? `${linkedArtistName}'s music` : "Also an artist"} →
              </Link>
            )}
            {isOwner && (
              <Link href="/vendor" className="font-mono text-xs px-3 py-2.5 rounded-full border border-paper/30 text-paper/80 hover:bg-paper/10">
                Edit in Vendor portal
              </Link>
            )}
          </div>
        </div>
      </section>

      {(vendor.categories ?? []).length > 0 && (
        <div className="flex flex-wrap gap-1.5 -mt-4">
          {(vendor.categories ?? []).map((c: string) => (
            <Link key={c} href={`/vendors?c=${c}`} className="font-mono text-[11px] px-2.5 py-1 rounded-full border border-paper/20 text-paper/70 hover:border-gold/50">
              {vendorCategoryLabel(c)}
            </Link>
          ))}
        </div>
      )}

      <div className="grid lg:grid-cols-[1fr_20rem] gap-8 items-start">
        {/* Listings */}
        <section id="shop" className="flex flex-col gap-4 scroll-mt-24">
          <h2 className="font-display text-2xl">Products &amp; services</h2>
          {products.length === 0 && <p className="font-mono text-sm text-paper/50">Nothing listed yet. Check back soon.</p>}
          <div className="grid sm:grid-cols-2 gap-5">
            {products.map((p: any) => (
              <article key={p.id} className="border border-paper/15 rounded-xl overflow-hidden bg-paper/5 flex flex-col hover:border-gold/40 transition-colors">
                <div className="aspect-[4/3] bg-paper/10 flex overflow-x-auto snap-x snap-mandatory">
                  {(p.image_urls ?? []).map((url: string) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={url} src={url} alt="" className="w-full h-full object-cover flex-shrink-0 snap-center" />
                  ))}
                </div>
                <div className="p-4 flex flex-col gap-2 flex-1">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="font-display text-lg">{p.title}</h3>
                    <span className="font-mono text-lg text-forest flex-shrink-0">{formatCents(p.price_cents)}</span>
                  </div>
                  <p className="font-mono text-[11px] text-paper/50">
                    {p.kind === "service"
                      ? "🗓️ Service · request a date, pay once the vendor accepts"
                      : p.is_pod
                      ? "📦 Made to order · printed & shipped by Fyby · shipping at checkout"
                      : `📦 Ships · ${p.shipping_cents > 0 ? `${formatCents(p.shipping_cents)} shipping` : "free shipping"}`}
                    {(p.image_urls ?? []).length > 1 && " · swipe for more photos"}
                  </p>
                  {p.description && <p className="text-paper/70 text-sm whitespace-pre-line">{p.description}</p>}
                  <div className="mt-auto pt-2">
                    {isOwner ? (
                      <p className="font-mono text-xs text-gold">★ Your listing</p>
                    ) : canSell ? (
                      <VendorBuyForm productId={p.id} isService={p.kind === "service"} pod={podVariantsFor(p)} />
                    ) : (
                      <p className="font-mono text-xs text-paper/50">Not taking orders right now.</p>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
          <p className="font-mono text-[11px] text-paper/50">{VENDOR_BUYER_NOTE}</p>
        </section>

        {/* Sidebar: about, website, and why to order here */}
        <aside className="flex flex-col gap-5 lg:sticky lg:top-24">
          {vendor.bio && (
            <div className="border border-paper/15 rounded-xl p-5 bg-paper/5">
              <h2 className="font-display text-lg mb-2">About {vendor.business_name}</h2>
              <p className="text-paper/80 text-sm whitespace-pre-line">{vendor.bio}</p>
            </div>
          )}

          {vendor.website_url && (
            <div className="border border-paper/15 rounded-xl p-5 bg-paper/5">
              <h2 className="font-display text-lg mb-1">Website</h2>
              <p className="font-mono text-xs text-paper/60 mb-3">Learn more about {vendor.business_name}.</p>
              <a
                href={vendor.website_url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="inline-block font-mono text-xs px-3 py-2 rounded-full border border-gold/40 text-gold hover:bg-gold/10 break-all"
              >
                {websiteHost ?? "Visit website"} ↗
              </a>
            </div>
          )}

          <div className="border border-gold/30 rounded-xl p-5 bg-gold/5">
            <h2 className="font-display text-lg text-gold mb-2">Why order through Fyby</h2>
            <ul className="text-sm text-paper/80 flex flex-col gap-1.5">
              <li>🔒 Secure checkout. Your card is handled by Stripe, never shared.</li>
              <li>🧾 Order receipt and a record of every purchase.</li>
              <li>🤝 Fyby support if something goes wrong with your order.</li>
              <li>💸 You support a local business and the Fyby music community.</li>
            </ul>
            <p className="font-mono text-[11px] text-paper/50 mt-3">
              Only orders placed and paid on Fyby are covered by Fyby checkout and support. Purchases made on outside
              websites are between you and the vendor.
            </p>
          </div>
        </aside>
      </div>
    </main>
  );
}
