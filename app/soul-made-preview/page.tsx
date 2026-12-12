"use client";

// TEMPORARY demo page for reviewing the Soul Made label with sample data.
// Lives only on the preview/soul-made-demo branch; never merge.
import { useState } from "react";
import StorefrontGrid from "@/app/StorefrontGrid";
import DiscoverTabs from "@/app/discover/DiscoverTabs";
import { SoulMadeCheckbox } from "@/app/SoulMade";
import { AI_DISCLOSURE_LEVELS, type AiDisclosureLevel } from "@/lib/aiDisclosure";
import { GENRES } from "@/lib/genres";

const artist = (id: string, name: string) => ({ id, profiles: { display_name: name } });
const base = { price_cents: 400, cover_url: null, preview_url: null, subgenre: null, custom_tag: null, explicit: false, verification_status: "none" };
const tracks: any[] = [
  { ...base, id: "00000000-0000-0000-0000-000000000001", title: "Morning Psalm", genre: "Gospel/Christian", ai_disclosure: "human", no_ai: true, artists: artist("a1", "Sample Artist One") },
  { ...base, id: "00000000-0000-0000-0000-000000000002", title: "Velvet Nights", genre: "R&B/Soul", ai_disclosure: "human", no_ai: true, artists: artist("a2", "Sample Artist Two") },
  { ...base, id: "00000000-0000-0000-0000-000000000003", title: "Neon Circuit", genre: "Electronic/Dance", ai_disclosure: "ai_generated", no_ai: false, artists: artist("a3", "Sample Artist Three") },
  { ...base, id: "00000000-0000-0000-0000-000000000004", title: "Back Porch", genre: "R&B/Soul", ai_disclosure: "human", no_ai: false, artists: artist("a4", "Sample Artist Four") },
];
const noop = () => {};

export default function SoulMadePreview() {
  const [ai, setAi] = useState<AiDisclosureLevel>("human");
  const [noAi, setNoAi] = useState(true);
  return (
    <main className="max-w-5xl mx-auto px-6 py-12 space-y-12">
      <p className="font-mono text-xs text-flame">Sample data only. This page is a preview and isn&apos;t on getfyby.com.</p>

      <section className="max-w-xl space-y-4">
        <h2 className="font-display text-2xl text-gold">1. Upload page</h2>
        <div>
          <label className="block font-mono text-xs text-paper/60 mb-1">Did AI play a part in making this track?</label>
          <select value={ai} onChange={(e) => setAi(e.target.value as AiDisclosureLevel)} className="w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper font-mono">
            {AI_DISCLOSURE_LEVELS.map((l) => (
              <option key={l.value} value={l.value} className="bg-ink text-paper">{l.label}</option>
            ))}
          </select>
        </div>
        <SoulMadeCheckbox checked={noAi} onChange={setNoAi} aiDisclosure={ai} />
      </section>

      <section>
        <h2 className="font-display text-2xl text-gold mb-4">2. Storefront rows</h2>
        <StorefrontGrid tracks={tracks} startCheckout={noop} startAlbumCheckout={noop} isLoggedIn={false} albumByTrackId={{}} albumTrackCounts={{}} blockedTrackIds={[]} allGenres={[...GENRES]} />
      </section>

      <section>
        <h2 className="font-display text-2xl text-gold mb-4">3. Discover genre list</h2>
        <DiscoverTabs recencyTracks={tracks} personalizedTracks={[]} trendingTracks={[]} hasPersonalization={false} isLoggedIn={false} startCheckout={noop} blockedTrackIds={[]} allGenres={[...GENRES]} />
      </section>
    </main>
  );
}
