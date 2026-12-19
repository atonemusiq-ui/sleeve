import { createClient } from "@/lib/supabase/server";
import { featureOn } from "@/lib/phaseServer";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { redirect } from "next/navigation";
import Link from "next/link";
import TrackList from "../TrackList";
import VideoPremiereSection from "../VideoPremiereSection";
import type { Contributor } from "../ContributorManager";
import { GENRES } from "@/lib/genres";
import { planOf } from "@/lib/plans";
import { canUseSongVideos, songVideosFreeForNow } from "@/lib/songVideo/plan";

const SIGNED_URL_TTL_SECONDS = 60 * 60;

// Browsing/editing already-released tracks, split out from the Music
// Library page (app/dashboard/library/page.tsx) — that page is for adding
// new music and bundling albums, this one's for managing what's already
// out, so each has its own focused page instead of one long combined view.
export default async function CatalogPage({
  searchParams,
}: {
  // ?uploaded=<trackId> is set by the upload form right after a song is
  // released, to confirm it and point the artist at it.
  // ?video=<trackId> opens that song's video (from the "ready to post" email).
  searchParams?: { uploaded?: string; video?: string };
}) {
  const supabase = createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, display_name")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "artist") {
    redirect("/");
  }

  const { data: artist } = await supabase
    .from("artists")
    .select("id, plan")
    .eq("user_id", user.id)
    .single();

  // Service-role read: audio_path, verification_note and frozen_reason are
  // hidden from the public API (supabase/security_hide_track_columns.sql).
  // Safe because it's scoped to this signed-in artist's own artist_id.
  const supabaseAdmin = createServiceRoleClient();
  const { data: tracks, error } = artist?.id
    ? await supabaseAdmin
        .from("tracks")
        .select(
          "id, title, price_cents, created_at, audio_path, audio_url, cover_url, preview_url, genre, subgenre, custom_tag, ai_disclosure, explicit, verification_status, verification_note, frozen, frozen_reason, radio_opt_in, mood, release_at, license_enabled, license_beat_cents, license_standard_cents, license_commercial_cents, vinyl_url"
        )
        .eq("artist_id", artist.id)
        .order("created_at", { ascending: false })
    : { data: [], error: null };

  // Admin-approved genre suggestions sit alongside the fixed list wherever a
  // genre picker is offered — TrackList's per-track edit form needs this too.
  const { data: approvedGenreRows } = await supabase.from("approved_genres").select("name").order("name");
  const allGenres = [...GENRES, ...(approvedGenreRows ?? []).map((g) => g.name)];

  // Audio lives in the private "track-audio" bucket, so playback here needs
  // a signed URL — ownership was already verified above (tracks scoped to
  // this artist's own artist_id), so it's safe to mint these with the
  // service-role client rather than a separate storage RLS round trip.
  const tracksWithPlayUrls = await Promise.all(
    (tracks ?? []).map(async (track) => {
      if (track.audio_path) {
        const { data: signed } = await supabaseAdmin.storage
          .from("track-audio")
          .createSignedUrl(track.audio_path, SIGNED_URL_TTL_SECONDS);
        return { ...track, playUrl: signed?.signedUrl ?? null };
      }
      return { ...track, playUrl: track.audio_url ?? null };
    })
  );

  // Contributors + their running "owed" totals, grouped by track so
  // TrackList can render each track's own contributor list. RLS ("artists
  // manage contributors on their own tracks" in supabase/schema.sql) already
  // scopes both queries to this artist even without the explicit filters
  // below, but the filters keep the query itself intention-revealing.
  const trackIds = (tracks ?? []).map((t) => t.id);

  const { data: contributorRows } = trackIds.length
    ? await supabase
        .from("contributors")
        .select("id, track_id, name, email, phone, publishing_info, percentage, stripe_account_id, onboarding_token")
        .in("track_id", trackIds)
    : { data: [] as any[] };

  const contributorIds = (contributorRows ?? []).map((c) => c.id);

  const { data: owedRows } = contributorIds.length
    ? await supabase
        .from("contributor_payouts")
        .select("contributor_id, amount_owed_cents")
        .eq("status", "owed")
        .in("contributor_id", contributorIds)
    : { data: [] as any[] };

  const owedByContributor = new Map<string, number>();
  for (const row of owedRows ?? []) {
    owedByContributor.set(
      row.contributor_id,
      (owedByContributor.get(row.contributor_id) ?? 0) + (row.amount_owed_cents ?? 0)
    );
  }

  const contributorsByTrack: Record<string, Contributor[]> = {};
  for (const c of contributorRows ?? []) {
    const list = contributorsByTrack[c.track_id] ?? [];
    list.push({ ...c, owedCents: owedByContributor.get(c.id) ?? 0 });
    contributorsByTrack[c.track_id] = list;
  }

  // Phase 10: active (or queued) Radio Premieres per track, for the
  // premiere status line on each TrackList row. RLS ("artists can read
  // their own radio premieres") scopes this to the artist's own rows.
  const premiereEndsByTrack: Record<string, string> = {};
  if (artist?.id) {
    const { data: premiereRows } = await supabase
      .from("radio_premieres")
      .select("track_id, ends_at")
      .eq("artist_id", artist.id)
      .gt("ends_at", new Date().toISOString());
    for (const row of premiereRows ?? []) {
      const current = premiereEndsByTrack[row.track_id];
      if (!current || row.ends_at > current) premiereEndsByTrack[row.track_id] = row.ends_at;
    }
  }

  // Phase 10: this artist's Fyby TV video premieres that haven't ended.
  const { data: tvPremiereRows } = artist?.id
    ? await supabase
        .from("fyby_tv_videos")
        .select("id, title, starts_at, ends_at")
        .eq("artist_id", artist.id)
        .eq("category", "premiere")
        .gt("ends_at", new Date().toISOString())
        .order("starts_at")
    : { data: [] as any[] };

  const justUploaded = searchParams?.uploaded
    ? (tracks ?? []).find((t: any) => t.id === searchParams.uploaded) ?? null
    : null;
  const videoAccess = songVideosFreeForNow()
    ? "free"
    : canUseSongVideos(planOf(artist?.plan))
      ? "included"
      : "locked";

  const justUploadedIsPreorder = Boolean(
    justUploaded?.release_at && new Date(justUploaded.release_at) > new Date()
  );

  return (
    <main className="max-w-5xl mx-auto px-6 py-12">
      <header className="mb-12">
        <Link href="/dashboard/library" className="font-mono text-xs text-paper/50 hover:text-gold">
          &larr; Music Library
        </Link>
        <h1 className="font-display text-3xl text-gold mt-2">Your Catalog</h1>
      </header>

      {justUploaded && (
        <div
          role="status"
          className="mb-10 rounded-lg border border-green-500/40 bg-green-500/10 px-5 py-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="font-display text-lg text-green-400">✓ Your song is uploaded</p>
            <p className="font-mono text-xs text-paper/70 mt-1">
              <span className="text-paper">&ldquo;{justUploaded.title}&rdquo;</span>{" "}
              {justUploadedIsPreorder
                ? "is set up as a pre-order. Fans can order it now, and it releases on its date."
                : videoAccess === "locked"
                  ? "is live on Fyby. It's highlighted below, where you can edit it, add contributors and share it."
                  : "is live on Fyby. We're making a video for you to post, and we'll email it to you."}
              {justUploaded.ai_disclosure === "ai_generated" && (
                <>
                  {" "}Because it&apos;s marked 100% AI, it&apos;s also in the{" "}
                  <Link href="/ai-music" className="text-gold hover:underline">
                    AI Music section
                  </Link>
                  .
                </>
              )}
            </p>
          </div>
          <div className="flex gap-4 font-mono text-xs flex-shrink-0">
            <a href={`#track-${justUploaded.id}`} className="text-gold hover:underline">
              See my song
            </a>
            <Link href="/dashboard/library" className="text-paper/60 hover:text-gold">
              Upload another
            </Link>
          </div>
        </div>
      )}

      {/* Phase 10: how Fyby Radio works for artists, right where the
          per-song radio controls live. */}
      <section className="mb-10 rounded-lg border border-gold/30 bg-gold/5 px-5 py-4">
        <h2 className="font-display text-lg text-gold">📻 Get your music on Fyby Radio</h2>
        <ul className="mt-2 flex flex-col gap-1.5 font-mono text-xs text-paper/70 list-disc pl-4">
          <li>
            Check <span className="text-paper">Play on Fyby Radio</span> on any song below. Fans hear the
            full song free, with a Buy button on screen the whole time. Turn it off anytime.
          </li>
          <li>Add a mood so your song also plays on mood stations like Chill or Sunday Morning.</li>
          <li>
            New artists get extra plays free for their first month, and new songs get a boost for their
            first two weeks.
          </li>
          <li>
            <span className="text-paper">Premiere on Fyby Radio</span> puts a song in heavy rotation and on
            the homepage. Pro members get six free 7-day premieres a year.
          </li>
          <li>
            <span className="text-paper">Copy radio link</span> gives you a page to share on social media so
            fans can tune in and hear your song first.
          </li>
        </ul>
        {process.env.NEXT_PUBLIC_RADIO_ENABLED !== "true" && (
          <p className="mt-3 font-mono text-xs text-paper/50">
            Fyby Radio is launching soon. Songs you opt in now will be on the air from day one.
          </p>
        )}
      </section>

      {artist?.id && (
        <VideoPremiereSection
          isPro={artist.plan === "pro"}
          tracks={(tracks ?? []).filter((t: any) => !t.frozen).map((t: any) => ({ id: t.id, title: t.title }))}
          activePremieres={(tvPremiereRows ?? []).map((p: any) => ({
            id: p.id,
            title: p.title,
            startsAt: p.starts_at,
            endsAt: p.ends_at,
          }))}
        />
      )}

      <div className="ticket-divider mb-10" />

      {error && <p className="text-rust font-mono text-sm">Couldn&apos;t load tracks: {error.message}</p>}

      {!error && (!tracks || tracks.length === 0) && (
        <p className="text-paper/50 font-mono text-sm">
          Nothing released yet.{" "}
          <Link href="/dashboard/library" className="text-gold">
            Release your first track
          </Link>
          .
        </p>
      )}

      {artist?.id && (
        <TrackList
          tracks={tracksWithPlayUrls}
          artistId={artist.id}
          contributorsByTrack={contributorsByTrack}
          allGenres={allGenres}
          premiereEndsByTrack={premiereEndsByTrack}
          isPro={artist.plan === "pro"}
          vinylEnabled={featureOn("vinyl")}
          highlightTrackId={justUploaded?.id ?? null}
          openVideoTrackId={searchParams?.video ?? null}
          videoAccess={videoAccess}
          artistName={profile?.display_name ?? ""}
        />
      )}
    </main>
  );
}
