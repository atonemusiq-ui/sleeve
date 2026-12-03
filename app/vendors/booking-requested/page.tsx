import Link from "next/link";
import { isUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

// Shown right after a fan sends a booking request (app/actions/vendors.ts
// requestVendorBooking). No payment has happened yet.
export default function BookingRequestedPage({ searchParams }: { searchParams: { v?: string } }) {
  const vendorId = isUuid(searchParams.v) ? searchParams.v : null;
  return (
    <main className="max-w-xl mx-auto px-6 py-24 text-center">
      <h1 className="font-display text-3xl text-gold mb-4">Request sent 🗓️</h1>
      <p className="text-paper/70 mb-4">
        Your booking request is with the vendor. They&apos;ll review it and, if they can take it, send a secure link to
        your email to pay and lock in your date.
      </p>
      <p className="font-mono text-xs text-paper/50 mb-10">You haven&apos;t been charged anything.</p>
      <div className="flex justify-center gap-3">
        {vendorId && (
          <Link href={`/vendors/${vendorId}`} className="font-mono text-sm px-4 py-2 rounded border border-gold/40 text-gold hover:bg-gold/10">
            Back to the vendor
          </Link>
        )}
        <Link href="/vendors" className="font-mono text-sm px-4 py-2 rounded border border-paper/20 text-paper/70 hover:bg-paper/10">
          More vendors
        </Link>
      </div>
    </main>
  );
}
