"use client";

import { useState } from "react";
import { startVendorCheckout } from "@/app/actions/vendors";
import { MAX_VENDOR_QUANTITY } from "@/lib/vendors";

// Earliest date a fan can request: today (local). Stripe collects payment
// now; the vendor confirms the actual time with the customer.
function todayLocalIso() {
  const d = new Date();
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - off).toISOString().slice(0, 10);
}

export default function VendorBuyForm({ productId, isService }: { productId: string; isService: boolean }) {
  const [busy, setBusy] = useState(false);

  if (isService) {
    return (
      <form action={startVendorCheckout} onSubmit={() => setBusy(true)} className="flex flex-col gap-2">
        <input type="hidden" name="productId" value={productId} />
        <div className="flex flex-col gap-1">
          <label className="font-mono text-[11px] text-paper/60">Pick a date</label>
          <input
            type="date"
            name="bookingDate"
            required
            min={todayLocalIso()}
            className="bg-paper/5 border border-paper/20 rounded px-3 py-2 font-mono text-xs text-paper"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="font-mono text-[11px] text-paper/60">Preferred time (optional)</label>
          <input
            type="text"
            name="bookingTime"
            placeholder="e.g. afternoon, or 2–4pm"
            maxLength={60}
            className="bg-paper/5 border border-paper/20 rounded px-3 py-2 font-mono text-xs text-paper"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="font-mono text-[11px] text-paper/60">Where is it? (optional)</label>
          <input
            type="text"
            name="bookingLocation"
            placeholder="City or venue"
            maxLength={120}
            className="bg-paper/5 border border-paper/20 rounded px-3 py-2 font-mono text-xs text-paper"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="font-mono text-[11px] text-paper/60">Details (optional)</label>
          <textarea
            name="bookingNotes"
            rows={2}
            placeholder="Anything the vendor should know"
            maxLength={500}
            className="bg-paper/5 border border-paper/20 rounded px-3 py-2 font-mono text-xs text-paper resize-none"
          />
        </div>
        <button
          type="submit"
          disabled={busy}
          className="font-mono text-sm px-4 py-2 rounded bg-gold text-ink font-semibold hover:opacity-90 disabled:opacity-60"
        >
          {busy ? "Opening checkout…" : "Request & pay to book"}
        </button>
        <p className="font-mono text-[10px] text-paper/40">
          You pay now to reserve. The vendor confirms your date and the exact time with you.
        </p>
      </form>
    );
  }

  return (
    <form action={startVendorCheckout} onSubmit={() => setBusy(true)} className="flex items-center gap-2">
      <input type="hidden" name="productId" value={productId} />
      <select name="quantity" defaultValue="1" className="bg-paper/5 border border-paper/20 rounded px-2 py-2 font-mono text-xs text-paper" aria-label="Quantity">
        {Array.from({ length: MAX_VENDOR_QUANTITY }, (_, i) => i + 1).map((n) => (
          <option key={n} value={n} className="bg-ink">
            {n}
          </option>
        ))}
      </select>
      <button
        type="submit"
        disabled={busy}
        className="flex-1 font-mono text-sm px-4 py-2 rounded bg-gold text-ink font-semibold hover:opacity-90 disabled:opacity-60"
      >
        {busy ? "Opening checkout…" : "Buy now"}
      </button>
    </form>
  );
}
