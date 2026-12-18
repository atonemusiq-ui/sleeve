import { createClient } from "@/lib/supabase/server";
import { startCheckout, startAlbumCheckout } from "@/app/actions/checkout";
import { tracksNeedingCoverCredit } from "@/lib/coverCompliance";
import { GENRES } from "@/lib/genres";
import Link from "next/link";
import StorefrontGrid from "./StorefrontGrid";
import HeroSection from "./HeroSection";
import HowItWorks from "./HowItWorks";
import TrustFooter from "./TrustFooter";
import FounderStory from "./FounderStory";
import FeaturedTracks from "./FeaturedTracks";
import RowScrollArrows from "./RowScrollArrows";
import SalesCounter from "./SalesCounter";
import RadioHero from "./RadioHero";
import FybyTV from "./FybyTV";
import { fetchFybyTvVideos } from "@/lib/fybyTvServer";
import { radioPreviewTrack } from "@/lib/radioPreview";
import FybyLogo, { FybyWordmark } from "./FybyLogo";
import { featureMap, featureOn } from "@/lib/phaseServer";
import { getT } from "@/lib/i18n/server";
import LanguageMenu from "./LanguageMenu";
import { cookies } from "next/headers";
import { ADMIN_UI_COOKIE } from "@/lib/admin";
import { isAdminRequest } from "@/lib/phaseServer";

export default async function StorefrontPage() {
  const supabase = createClient();
  const t = getT();

  // artists!inner (rather than the plain artists(...) embed) turns the join
  // into an inner join, which is what lets .eq("artists.is_active", ...)
  // actually filter rows here — a plain left-embed can't be filtered by a
  // column on the embedded table. This is what keeps a canceled artist's
  // tracks (see app/actions/artist.ts's setArtistActive) off the storefront.
  const { data: tracks, error } = await supabase
    .from("tracks")
    .select(
      "id, title, price_cents, created_at, cover_url, preview_url, genre, subgenre, custom_tag, ai_disclosure, explicit, verification_status, release_at, artists!inner ( id, user_id, profiles ( display_name ) )"
    )
    .eq("artists.is_active", true)
    // A frozen track (app/admin/moderation/page.tsx's freezeTrack) is pulled
    // from every public listing the same way an inactive artist's tracks
    // are — see the matching comment above.
    .eq("frozen", false)
    .order("created_at", { ascending: false });

  // Admin-approved genre suggestions (see app/actions/genres.ts and
  // app/admin/genres/page.tsx) get their own row on the storefront too,
  // alongside the fixed list in lib/genres.ts.
  const { data: approvedGenreRows } = await supabase.from("approved_genres").select("name").order("name");
  const allGenres = [...GENRES, ...(approvedGenreRows ?? []).map((g) => g.name)];

  const normalizedTracks = (tracks ?? []).map((track: any) => ({
    ...track,
    // The Verified badge ships in Phase 2 (lib/phases.ts); hide it before then.
    verification_status: featureOn("verified") ? track.verification_status : null,
    artists: Array.isArray(track.artists)
      ? {
          ...track.artists[0],
          profiles: Array.isArray(track.artists[0]?.profiles)
            ? track.artists[0].profiles[0] ?? null
            : track.artists[0]?.profiles ?? null,
        }
      : track.artists,
  }));

  // Albums are publicly readable (see supabase/schema.sql), so every track
  // that belongs to one can offer a "Buy full album" option alongside its
  // own "Buy this song" — built as a track_id -> album lookup so
  // StorefrontGrid doesn't need to know anything about the albums table
  // itself. A track only ever belongs to one album in practice, so the
  // first match wins if that ever isn't true.
  const { data: albumTrackRows } = await supabase
    .from("album_tracks")
    .select("track_id, albums ( id, title, price_cents )");

  const albumByTrackId: Record<string, { id: string; title: string; price_cents: number }> = {};
  for (const row of albumTrackRows ?? []) {
    const album = row.albums as any;
    if (album && !albumByTrackId[row.track_id]) {
      albumByTrackId[row.track_id] = { id: album.id, title: album.title, price_cents: album.price_cents };
    }
  }
  const albumTrackCounts: Record<string, number> = {};
  for (const row of albumTrackRows ?? []) {
    const album = row.albums as any;
    if (album) albumTrackCounts[album.id] = (albumTrackCounts[album.id] ?? 0) + 1;
  }

  // Cover songs (see lib/coverCompliance.ts) can't be sold until the artist
  // has credited the original songwriter/producer as a contributor — this
  // never exposes who the contributor is, just which tracks are blocked.
  const blockedTrackIds = Array.from(
    await tracksNeedingCoverCredit(normalizedTracks.map((t) => ({ id: t.id, genre: t.genre })))
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  let role: string | null = null;
  if (user) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();
    role = profile?.role ?? null;
  }

  // Which release-phase features are on for this request (lib/phases.ts).
  const features = featureMap();

  // Fyby TV (Phase 10): the homepage video player.
  const tvVideos = features.tv ? await fetchFybyTvVideos() : [];

  // Sample song for the radio "Coming soon" preview (lib/radioPreview.ts).
  const previewTrack = radioPreviewTrack(normalizedTracks);

  return (
    <main className="max-w-5xl lg:max-w-6xl xl:max-w-7xl mx-auto px-6 lg:px-8 py-12">
      <header className="flex items-center justify-between mb-12">
        <div className="flex items-center gap-2.5">
          <FybyLogo className="h-8 w-8" />
          <h1 className="leading-none">
            <FybyWordmark className="text-3xl" />
          </h1>
        </div>
        <nav className="font-mono text-sm flex flex-col items-end gap-2">
          <div className="flex items-center gap-2">
            {/* Back office shortcut, admins only (lib/admin.ts). The homepage
                has its own header, so the top-bar one in SiteLogoBar
                doesn't show here. */}
            {(isAdminRequest() || cookies().has(ADMIN_UI_COOKIE)) && (
              <Link
                href="/admin"
                className="inline-flex items-center gap-1.5 font-mono text-xs px-3 py-1.5 rounded-full border border-gold/50 text-gold hover:bg-gold/10"
              >
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-3.5 w-3.5" aria-hidden>
                  <path d="M10 2.5 16 5v4.5c0 3.8-2.6 6.6-6 8-3.4-1.4-6-4.2-6-8V5l6-2.5Z" strokeLinejoin="round" />
                </svg>
                Admin
              </Link>
            )}
            <LanguageMenu />
          </div>
          {user ? (
            <div className="flex flex-wrap justify-end gap-x-4 gap-y-1">
              <Link href="/discover" className="hover:text-gold">
                {t("nav.discover")}
              </Link>
              {features.radio && (
                <Link href="/radio" className="hover:text-gold" title="Fyby Radio">
                  📻 {t("nav.radio")}
                </Link>
              )}
              {features.tv && (
                <Link href="/tv" className="hover:text-gold" title="Fyby TV">
                  📺 {t("nav.tv")}
                </Link>
              )}
              {features.merch && (
                <Link href="/merch" className="hover:text-gold" title="Fyby Merch Booth">
                  👕 {t("nav.merch")}
                </Link>
              )}
              {features.connect && (
                <Link href="/connect" className="hover:text-gold" title="Fyby Connect">
                  🤝 {t("nav.connect")}
                </Link>
              )}
              <Link href="/vendors" className="hover:text-gold" title="Fyby Vendors">
                🛍️ Vendors
              </Link>
              {features.ads && (
                <Link href="/advertise" className="hover:text-gold" title="Advertise with Fyby">
                  {t("nav.advertise")}
                </Link>
              )}
              {features.aiMusic && (
                <Link href="/ai-music" className="hover:text-gold">
                  {t("nav.aiMusic")}
                </Link>
              )}
              <Link href="/library" className="hover:text-gold">
                {t("nav.myMusic")}
              </Link>
                          <Link href="/artists" className="hover:text-gold">{t("nav.artists")}</Link>
              <Link href="/accounts" className="hover:text-gold">
                My accounts
              </Link>
              {role === "artist" && (
                <Link href="/dashboard" className="hover:text-gold">
                  {t("nav.dashboard")}
                </Link>
              )}
              {role === "vendor" && (
                <Link href="/vendor" className="hover:text-gold">
                  Vendor portal
                </Link>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap justify-end gap-x-4 gap-y-1">
              <Link href="/discover" className="hover:text-gold">
                {t("nav.discover")}
              </Link>
              {features.radio && (
                <Link href="/radio" className="hover:text-gold" title="Fyby Radio">
                  📻 {t("nav.radio")}
                </Link>
              )}
              {features.tv && (
                <Link href="/tv" className="hover:text-gold" title="Fyby TV">
                  📺 {t("nav.tv")}
                </Link>
              )}
              {features.merch && (
                <Link href="/merch" className="hover:text-gold" title="Fyby Merch Booth">
                  👕 {t("nav.merch")}
                </Link>
              )}
              {features.connect && (
                <Link href="/connect" className="hover:text-gold" title="Fyby Connect">
                  🤝 {t("nav.connect")}
                </Link>
              )}
              <Link href="/vendors" className="hover:text-gold" title="Fyby Vendors">
                🛍️ Vendors
              </Link>
              {features.ads && (
                <Link href="/advertise" className="hover:text-gold" title="Advertise with Fyby">
                  {t("nav.advertise")}
                </Link>
              )}
              {features.aiMusic && (
                <Link href="/ai-music" className="hover:text-gold">
                  {t("nav.aiMusic")}
                </Link>
              )}
                          <Link href="/artists" className="hover:text-gold">{t("nav.artists")}</Link>
              <Link href="/login" className="hover:text-gold">
                {t("nav.logIn")}
              </Link>
              <Link href="/signup" className="hover:text-gold">
                {t("nav.signUp")}
              </Link>
            </div>
          )}
        </nav>
      </header>

      {/* Hero, "How it works", and the trust footer are the marketing case
          for signing up — shown only to logged-out visitors. Logged-in
          users (fans and artists alike) go straight to browsing below. */}
      {/* Live "songs sold on Fyby" counter, with a smaller "songs uploaded
          by N artists" badge under it, for everyone. */}
      <SalesCounter />

      {!user && <HeroSection />}

      {/* Fyby Radio (Phase 10): for everyone, logged in or not. Shows a
          "Coming soon" preview until the radio is switched on; the preview's
          sample player uses the newest real track on Fyby. */}
      {features.radio && <RadioHero previewTrack={previewTrack} />}

      {/* Fyby TV (Phase 10): premieres, What's New, and How-To videos. */}
      {features.tv && <FybyTV videos={tvVideos} isLoggedIn={Boolean(user)} />}

      {!user && normalizedTracks.length > 0 && (
        <FeaturedTracks
          tracks={normalizedTracks.slice(0, 3)}
          startCheckout={startCheckout}
          isLoggedIn={Boolean(user)}
        />
      )}

      <p className="text-paper/40 font-mono text-xs mb-10 max-w-xl">
        {t("home.aiNote")}
        {features.aiMusic ? t("home.aiNoteMarketLead") : "."}
        {features.aiMusic && (
          <>
            <Link href="/ai-music" className="text-gold">
              {t("home.aiNoteMarketLink")}
            </Link>
            {t("home.aiNoteMarketTail")}
          </>
        )}
        {t("home.discoverLead")}
        <Link href="/discover" className="text-gold">
          {t("home.discoverLink")}
        </Link>
        .
      </p>

      <div className="ticket-divider mb-10" />

      {error && (
        <p className="text-rust font-mono text-sm">{t("home.loadError", { message: error.message })}</p>
      )}

      {!error && (!tracks || tracks.length === 0) && (
        <p className="text-paper/50 font-mono text-sm">{t("store.noTracks")}</p>
      )}

      {!error && tracks && tracks.length > 0 && (
        <StorefrontGrid
          tracks={normalizedTracks}
          startCheckout={startCheckout}
          startAlbumCheckout={startAlbumCheckout}
          isLoggedIn={Boolean(user)}
          albumByTrackId={albumByTrackId}
          albumTrackCounts={albumTrackCounts}
          blockedTrackIds={blockedTrackIds}
          allGenres={allGenres}
        />
      )}

      {!user && (
        <>
          <HowItWorks />
          <FounderStory />
          <TrustFooter />
        </>
      )}
      <RowScrollArrows />
    </main>
  );
}
