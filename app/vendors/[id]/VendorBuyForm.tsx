"use client";

import { useState } from "react";
import { startVendorCheckout, requestVendorBooking } from "@/app/actions/vendors";
import { MAX_VENDOR_QUANTITY } from "@/lib/vendors";

// Earliest date a fan can request: today (local).
function todayLocalIso() {
  const d = new Date();
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - off).toISOString().slice(0, 10);
}

type PodVariant = { id: number; size: string; priceCents: number };

export default function VendorBuyForm({
  productId,
  isService,
  pod,
}: {
  productId: string;
  isService: boolean;
  pod?: PodVariant[];
}) {
  const [busy, setBusy] = useState(false);

  // Print-on-demand: fan picks a size (Printful variant) + quantity.
  if (pod && pod.length > 0) {
    return <PodBuyForm productId={productId} variants={pod} />;
  }

  // Services are booked by request: the fan proposes a date and leaves their
  // contact; the vendor accepts (and then the fan pays) or declines. No charge
  // happens here.
  if (isService) {
    return (
      <form action={requestVendorBooking} onSubmit={() => setBusy(true)} className="flex flex-col gap-2">
        <input type="hidden" name="productId" value={productId} />
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1">
            <label className="font-mono text-[11px] text-paper/60">Date</label>
            <input
              type="date"
              name="bookingDate"
              required
              min={todayLocalIso()}
              className="bg-paper/5 border border-paper/20 rounded px-3 py-2 font-mono text-xs text-paper"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="font-mono text-[11px] text-paper/60">Time (optional)</label>
            <input
              type="text"
              name="bookingTime"
              placeholder="e.g. afternoon"
              maxLength={60}
              className="bg-paper/5 border border-paper/20 rounded px-3 py-2 font-mono text-xs text-paper"
            />
          </div>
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
        <div className="flex flex-col gap-1">
          <label className="font-mono text-[11px] text-paper/60">Your email</label>
          <input
            type="email"
            name="email"
            required
            placeholder="so the vendor can reach you"
            maxLength={120}
            className="bg-paper/5 border border-paper/20 rounded px-3 py-2 font-mono text-xs text-paper"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="font-mono text-[11px] text-paper/60">Phone (optional)</label>
          <input
            type="tel"
            name="phone"
            placeholder="(optional)"
            maxLength={40}
            className="bg-paper/5 border border-paper/20 rounded px-3 py-2 font-mono text-xs text-paper"
          />
        </div>
        <button
          type="submit"
          disabled={busy}
          className="font-mono text-sm px-4 py-2 rounded bg-gold text-ink font-semibold hover:opacity-90 disabled:opacity-60"
        >
          {busy ? "Sending request…" : "Request this booking"}
        </button>
        <p className="font-mono text-[10px] text-paper/40">
          No charge now. The vendor confirms your date, then sends a secure link to pay and lock it in.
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

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function PodBuyForm({ productId, variants }: { productId: string; variants: PodVariant[] }) {
  const [variantId, setVariantId] = useState<number>(variants[0]?.id ?? 0);
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const variant = variants.find((v) => v.id === variantId) ?? variants[0];
  if (!variant) return null;
  const priceVaries = new Set(variants.map((v) => v.priceCents)).size > 1;

  return (
    <form action={startVendorCheckout} onSubmit={() => setBusy(true)} className="flex flex-col gap-2">
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="variantId" value={variant.id} />
      <p className="font-display text-xl text-forest">{money(variant.priceCents * quantity)}</p>
      {variants.length > 1 && (
        <div className="flex flex-col gap-1">
          <label className="font-mono text-[11px] text-paper/60">Size</label>
          <select
            value={variantId}
            onChange={(e) => setVariantId(Number(e.target.value))}
            className="bg-paper/5 border border-paper/20 rounded px-3 py-2 font-mono text-xs text-paper"
          >
            {variants.map((v) => (
              <option key={v.id} value={v.id} className="bg-ink">
                {v.size}
                {priceVaries ? ` — ${money(v.priceCents)}` : ""}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <label className="font-mono text-[11px] text-paper/60">Quantity</label>
        <select
          name="quantity"
          value={quantity}
          onChange={(e) => setQuantity(Number(e.target.value))}
          className="bg-paper/5 border border-paper/20 rounded px-3 py-2 font-mono text-xs text-paper"
        >
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n} className="bg-ink">
              {n}
            </option>
          ))}
        </select>
      </div>
      <button
        type="submit"
        disabled={busy}
        className="font-mono text-sm px-4 py-2 rounded bg-gold text-ink font-semibold hover:opacity-90 disabled:opacity-60"
      >
        {busy ? "Opening checkout…" : `Buy · ${money(variant.priceCents * quantity)}`}
      </button>
      <p className="font-mono text-[10px] text-paper/40">Made to order. Shipping and any tax are added at checkout.</p>
    </form>
  );
}
