import type { Metadata } from "next";
import Link from "next/link";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { startBookingPayment } from "@/app/actions/vendors";
import { formatCents } from "@/lib/vendors";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Confirm your booking · Fyby",
  robots: { index: false, follow: false },
};

function formatDate(iso: string) {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

// The fan's secure pay link for an accepted booking (emailed by
// acceptVendorBooking). Loaded by the one-time pay token, service-role —
// no Fyby account needed, like a product checkout.
export default async function BookingPayPage({ params }: { params: { token: string } }) {
  const admin = createServiceRoleClient();
  const { data: booking } = await admin
    .from("vendor_bookings")
    .select(
      "id, status, product_title, final_price_cents, listed_price_cents, requested_date, requested_time, location, vendor_message, vendor_id, vendors ( id, business_name, logo_url )"
    )
    .eq("pay_token", params.token)
    .maybeSingle();

  const vendor: any = Array.isArray((booking as any)?.vendors) ? (booking as any).vendors[0] : (booking as any)?.vendors;

  if (!booking) {
    return (
      <main className="max-w-md mx-auto px-6 py-24 text-center">
        <h1 className="font-display text-2xl text-paper mb-3">Booking not found</h1>
        <p className="text-paper/60 mb-8">This link isn&apos;t valid. If you think it should be, ask the vendor to resend it.</p>
        <Link href="/vendors" className="font-mono text-sm px-4 py-2 rounded border border-gold/40 text-gold hover:bg-gold/10">
          Browse vendors
        </Link>
      </main>
    );
  }

  const priceCents = booking.final_price_cents ?? booking.listed_price_cents;
  const paid = booking.status === "paid" || booking.status === "fulfilled";
  const declined = booking.status === "declined";

  return (
    <main className="max-w-md mx-auto px-6 py-16">
      <div className="border border-paper/15 rounded-2xl bg-paper/5 p-6 flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-lg overflow-hidden bg-paper/10 flex items-center justify-center flex-shrink-0">
            {vendor?.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={vendor.logo_url} alt="" className="w-full h-full object-cover" />
            ) : (
              <span>🛍️</span>
            )}
          </div>
          <div>
            <p className="font-mono text-[11px] text-paper/50">{vendor?.business_name ?? "Fyby vendor"}</p>
            <h1 className="font-display text-xl text-paper">{booking.product_title}</h1>
          </div>
        </div>

        <div className="font-mono text-xs text-paper/70 flex flex-col gap-1 border-y border-paper/10 py-3">
          {booking.requested_date && <div>🗓️ {formatDate(booking.requested_date)}{booking.requested_time ? ` · ${booking.requested_time}` : ""}</div>}
          {booking.location && <div>📍 {booking.location}</div>}
          <div className="text-paper text-sm mt-1">Total: {formatCents(priceCents)}</div>
        </div>

        {booking.vendor_message && (
          <p className="font-mono text-xs text-paper/70 bg-paper/5 rounded px-3 py-2">
            <span className="text-gold">{vendor?.business_name ?? "Vendor"}:</span> {booking.vendor_message}
          </p>
        )}

        {paid ? (
          <p className="font-mono text-sm text-forest">✓ This booking is paid and confirmed. The vendor will be in touch.</p>
        ) : declined ? (
          <p className="font-mono text-sm text-rust">This request was declined. You weren&apos;t charged.</p>
        ) : booking.status !== "accepted" ? (
          <p className="font-mono text-sm text-paper/60">This booking is awaiting the vendor&apos;s response. Check back once they accept.</p>
        ) : (
          <form action={startBookingPayment} className="flex flex-col gap-2">
            <input type="hidden" name="token" value={params.token} />
            <button className="font-mono text-sm px-4 py-3 rounded bg-gold text-ink font-semibold hover:opacity-90">
              Pay {formatCents(priceCents)} &amp; confirm
            </button>
            <p className="font-mono text-[10px] text-paper/40 text-center">
              🔒 Secure checkout by Stripe. Sales tax may be added at checkout.
            </p>
          </form>
        )}
      </div>
      <p className="text-center mt-4">
        <Link href={vendor ? `/vendors/${vendor.id}` : "/vendors"} className="font-mono text-xs text-paper/50 hover:text-gold">
          ← Back to {vendor?.business_name ?? "vendor"}
        </Link>
      </p>
    </main>
  );
}
