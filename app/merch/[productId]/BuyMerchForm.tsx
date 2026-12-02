"use client";

import { useState } from "react";
import { startMerchCheckout } from "@/app/actions/merch";

type Variant = { id: number; size: string; priceCents: number };

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function SubmitButton({ label, pending }: { label: string; pending: boolean }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full sm:w-auto px-8 py-3.5 rounded-full bg-flame text-ink font-semibold text-lg hover:bg-gold transition-colors disabled:opacity-60"
    >
      {pending ? "Opening checkout…" : label}
    </button>
  );
}

// Size + quantity picker and the Buy button. Posts to the startMerchCheckout
// server action, which redirects to Stripe Checkout (shipping address and
// card are collected there).
export default function BuyMerchForm({ productId, variants }: { productId: string; variants: Variant[] }) {
  const [variantId, setVariantId] = useState<number>(variants[0]?.id ?? 0);
  const [quantity, setQuantity] = useState(1);
  const [pending, setPending] = useState(false);

  const variant = variants.find((v) => v.id === variantId) ?? variants[0];
  if (!variant) return null;

  // Some sizes (2XL and up) cost more; show the price per size when they differ.
  const priceVaries = new Set(variants.map((v) => v.priceCents)).size > 1;

  return (
    <form action={startMerchCheckout} onSubmit={() => setPending(true)} className="flex flex-col gap-4">
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="variantId" value={variant.id} />

      <p className="font-display text-3xl text-forest">{money(variant.priceCents * quantity)}</p>

      {variants.length > 1 && (
        <label className="flex flex-col gap-1.5">
          <span className="font-mono text-xs text-paper/60">Size</span>
          <select
            name="size"
            value={variantId}
            onChange={(e) => setVariantId(Number(e.target.value))}
            className="bg-ink border border-paper/25 rounded-lg px-3 py-2.5 text-paper text-sm min-h-[44px] w-full sm:w-48 focus:outline-none focus:border-gold"
          >
            {variants.map((v) => (
              <option key={v.id} value={v.id}>
                {v.size}
                {priceVaries ? ` — ${money(v.priceCents)}` : ""}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="flex flex-col gap-1.5">
        <span className="font-mono text-xs text-paper/60">Quantity</span>
        <select
          name="quantity"
          value={quantity}
          onChange={(e) => setQuantity(Number(e.target.value))}
          className="bg-ink border border-paper/25 rounded-lg px-3 py-2.5 text-paper text-sm min-h-[44px] w-full sm:w-48 focus:outline-none focus:border-gold"
        >
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>

      <SubmitButton pending={pending} label={`Buy · ${money(variant.priceCents * quantity)}`} />
      <p className="font-mono text-[11px] text-paper/50">Shipping and any tax are added at checkout.</p>
    </form>
  );
}
