"use client";

import { startAlbumCheckout } from "@/app/actions/checkout";
import { useT } from "@/app/I18nProvider";

// "Buy album" on the artist page (app/artists/[id]/page.tsx): the big button
// on each album card, and the small "buy the full album" link under every
// song that's on an album (compact). Sends this page as returnTo so a fan
// who has to log in first, or cancels at Stripe, comes back here.
export default function BuyAlbumForm({
  albumId,
  priceCents,
  isLoggedIn,
  compact = false,
  label,
}: {
  albumId: string;
  priceCents: number;
  isLoggedIn: boolean;
  compact?: boolean;
  label?: string;
}) {
  const t = useT();
  const price = `$${(priceCents / 100).toFixed(2)}`;

  return (
    <form action={startAlbumCheckout} className={compact ? "inline" : undefined}>
      <input type="hidden" name="albumId" value={albumId} />
      <input
        type="hidden"
        name="returnTo"
        value={typeof window !== "undefined" ? window.location.pathname + window.location.search : ""}
      />
      {compact ? (
        <button type="submit" className="font-mono text-[11px] text-gold hover:underline">
          {label ?? `${t("store.buyAlbum")} · ${price}`}
        </button>
      ) : (
        <button
          type="submit"
          className="font-mono text-sm px-4 py-2 rounded-lg bg-gold text-ink font-medium hover:opacity-90"
        >
          {isLoggedIn ? `${t("store.buyAlbum")} · ${price}` : `${t("store.logInToBuy")} · ${price}`}
        </button>
      )}
    </form>
  );
}
