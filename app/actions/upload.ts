
  "use server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { findDuplicateTrack } from "@/lib/fingerprint/check-duplicate";
import { isAllowedTrackPrice, trackPriceError } from "@/lib/trackPricing";
import { isValidGenre, isValidSubgenre, MAX_CUSTOM_TAG_LENGTH } from "@/lib/genres";
import { isAiDisclosureLevel, type AiDisclosureLevel } from "@/lib/aiDisclosure";
import { DEFAULT_TRACK_COVER_URL } from "@/lib/defaultCover";
import { isValidMood } from "@/lib/radio";
import { releaseAtFromDateInput } from "@/lib/preorder";
import { revalidatePath } from "next/cache";
import { sendNewReleaseEmails } from "@/lib/email";
import { siteOrigin } from "@/lib/siteUrl";
import { managingLink, isLabelMember } from "@/lib/labels";
import { COVERS_GENRE } from "@/lib/genres";
import { cleanSongRights, type CleanSongRights, type SongRightsInput } from "@/lib/songRights";
import { saveSongRights } from "@/lib/songRightsServer";

export type PublishTrackInput = {
  artistId: string;
  title: string;
  priceCents: number;
  audioPath: string;
  coverUrl: string | null;
  previewUrl: string | null;
  fingerprint: string;
  fingerprintDuration: number;
  genre: string | null;
  subgenre: string | null;
  customTag: string | null;
  aiDisclosure: AiDisclosureLevel;
  explicit: boolean;
  rightsAttested: boolean;
    lyrics: string | null;
  // Phase 10: Fyby Radio consent and optional mood tag (lib/radio.ts).
  radioOptIn: boolean;
  mood: string | null;
  // Optional pre-order release date ("YYYY-MM-DD" from a date input; see
  // lib/preorder.ts). Blank/omitted = released immediately.
  releaseDate?: string | null;
  // false = don't email the artist's mailing list about this song. Album
  // uploads (AlbumUploadForm.tsx) pass false for each song and send one
  // email for the whole album from finishAlbumUpload() instead.
  notifyFans?: boolean;
  // Fyby Label Accounts: release this song under one of the uploader's
  // labels (tracks.label_id). Blank = no label.
  labelId?: string | null;
  // Who wrote the song (lib/songRights.ts). Missing only from a page that was
  // already open when this step shipped; the song is then saved without
  // writers, to be filled in from the Catalog.
  rights?: SongRightsInput | null;
};

export type PublishTrackResult =
  | { status: "published"; trackId: string }
  | { status: "flagged"; similarity: number }
  | { status: "error"; message: string };

// The duplicate check has to happen server-side, in a server action the
// client can't skip — the storage uploads (audio/preview/cover) still happen
// directly from the browser (see app/dashboard/UploadForm.tsx), but the
// actual `tracks` row insert is gated behind this action rather than a
// direct client-side `.insert()`, so there's no path to publish a flagged
// duplicate by just not calling the check.
export async function publishTrack(input: PublishTrackInput): Promise<PublishTrackResult> {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { status: "error", message: "You need to be logged in to publish a track." };
  }

  const admin = createServiceRoleClient();

  // Confirm the artist row actually belongs to this user — the client sends
  // artistId, so don't trust it blindly even though the later `tracks`
  // insert also has this behind RLS in the (unused-here) client path.
  // Also allowed: a label member uploading for an artist on their label's
  // active roster (lib/labels.ts, supabase/labels.sql).
  const { data: artist } = await admin
    .from("artists")
    .select("id, user_id, is_ai")
    .eq("id", input.artistId)
    .maybeSingle();

  const ownsArtist = Boolean(artist && artist.user_id === user.id);
  const labelId = input.labelId || null;
  let labelLink: { labelId: string; labelSharePercent: number } | null = null;
  if (artist && labelId) {
    labelLink = await managingLink(user.id, artist.id, labelId);
    if (!labelLink) {
      // The artist themselves can still release under a label they're on
      // only if they're also a member of that label.
      if (!(ownsArtist && (await isLabelMember(user.id, labelId)))) {
        return { status: "error", message: "You can't release songs for this artist under that label." };
      }
    }
  }
  const managesArtist = artist && !ownsArtist ? Boolean(labelLink || (await managingLink(user.id, artist.id))) : false;

  if (!artist || (!ownsArtist && !managesArtist)) {
    return { status: "error", message: "That artist account doesn't match your login." };
  }

  if ((artist as any).is_ai && input.aiDisclosure === "human") {
    return { status: "error", message: "This is an AI artist, so the song has to be marked as made with AI." };
  }

  // Single-track pricing is a fixed $3/$4/$5 menu (see the price <select> in
  // UploadForm.tsx) — validated here too so a stale client or a direct call
  // can't slip an arbitrary price past the dropdown.
  if (!isAllowedTrackPrice(input.priceCents)) {
    return { status: "error", message: trackPriceError() };
  }

  // Genre is optional — an empty/null value is fine, but a non-empty one
  // must be either one of the fixed options (see lib/genres.ts and the
  // <select> in UploadForm.tsx) or a name an admin has approved off the
  // genre_suggestions queue (see app/actions/genres.ts and
  // app/admin/genres/page.tsx) — checked against the DB since that list
  // grows at runtime, unlike the fixed one.
  if (input.genre && !isValidGenre(input.genre)) {
    const { data: approved } = await admin
      .from("approved_genres")
      .select("id")
      .eq("name", input.genre)
      .maybeSingle();
    if (!approved) {
      return { status: "error", message: "That's not a recognized genre." };
    }
  }

  // Subgenre is only meaningful under a genre that has one — see
  // lib/genres.ts's SUBGENRES map — and, like genre, is unconstrained at the
  // DB layer so the list can grow without a migration.
  if (input.subgenre && !isValidSubgenre(input.genre, input.subgenre)) {
    return { status: "error", message: "That's not a recognized subgenre for this genre." };
  }

  const customTag = input.customTag?.trim() || null;
  if (customTag && customTag.length > MAX_CUSTOM_TAG_LENGTH) {
    return { status: "error", message: `Tag must be ${MAX_CUSTOM_TAG_LENGTH} characters or fewer.` };
  }

  // AI disclosure is a required 3-way choice (see lib/aiDisclosure.ts) — not
  // optional — and publishing requires confirming the rights attestation
  // shown next to it in UploadForm.tsx.
  if (!isAiDisclosureLevel(input.aiDisclosure)) {
    return { status: "error", message: "Please answer the AI disclosure question." };
  }
  if (!input.rightsAttested) {
    return {
      status: "error",
      message: "You must confirm you own the rights to this track before publishing.",
    };
  }

  if (input.mood && !isValidMood(input.mood)) {
    return { status: "error", message: "That's not a recognized mood." };
  }

  const release = releaseAtFromDateInput(input.releaseDate);
  if (release.error) {
    return { status: "error", message: release.error };
  }

  let rights: CleanSongRights | null = null;
  if (input.rights) {
    const checked = cleanSongRights(input.rights, { aiGenerated: input.aiDisclosure === "ai_generated" });
    if ("error" in checked) return { status: "error", message: checked.error };
    rights = checked.rights;
    // The Covers genre is what keeps covers off the radio and off sale until
    // the original writers are credited (lib/coverCompliance.ts).
    if ((rights.songType === "cover") !== (input.genre === COVERS_GENRE)) {
      return {
        status: "error",
        message:
          rights.songType === "cover"
            ? `Choose the ${COVERS_GENRE} genre for a cover song.`
            : `You chose the ${COVERS_GENRE} genre. Mark the song as a cover under "Who wrote this song?", or pick another genre.`,
      };
    }
    if (rights.licensePath && (!rights.licensePath.startsWith(`${input.artistId}/`) || rights.licensePath.includes(".."))) {
      return { status: "error", message: "That license file isn't in this artist's folder." };
    }
  }

  const match = await findDuplicateTrack(admin, input.fingerprint);
  if (match) {
    await admin.from("flagged_uploads").insert({
      uploader_id: user.id,
      new_track_title: input.title,
      matched_track_id: match.trackId,
      similarity_score: Math.round(match.similarity * 1000) / 1000,
    });
    return { status: "flagged", similarity: match.similarity };
  }

  // Every track gets real artwork — the artist's own upload (including one
  // pulled straight out of the audio file's own tags, see
  // lib/extractEmbeddedArtwork.ts) if provided, otherwise the generic Fyby
  // cover, rather than showing no artwork at all on the storefront/embed
  // widget.
  const { data: inserted, error } = await admin.from("tracks").insert({
    artist_id: input.artistId,
    title: input.title,
    price_cents: input.priceCents,
    audio_path: input.audioPath,
    cover_url: input.coverUrl || DEFAULT_TRACK_COVER_URL,
    preview_url: input.previewUrl,
    audio_fingerprint: input.fingerprint,
    fingerprint_duration: Math.round(input.fingerprintDuration),
    genre: input.genre || null,
    subgenre: input.subgenre || null,
    custom_tag: customTag,
    ai_disclosure: input.aiDisclosure,
    explicit: input.explicit,
        lyrics: input.lyrics || null,
    radio_opt_in: Boolean(input.radioOptIn),
    radio_opted_in_at: input.radioOptIn ? new Date().toISOString() : null,
    mood: input.mood || null,
    label_id: labelId,
    // Only written for a pre-order, so a normal upload's insert is exactly
    // what it was before this column existed.
    ...(release.releaseAt ? { release_at: release.releaseAt } : {}),
  }).select("id").single();

  if (error) {
    return { status: "error", message: `Saving track failed: ${error.message}` };
  }

  // The song is already live, so a problem here never undoes the upload: the
  // Catalog shows its songwriters as missing and the artist can add them.
  const savedRights = await saveSongRights(admin, {
    trackId: inserted.id,
    userId: user.id,
    artistId: input.artistId,
    rights,
  });
  if (savedRights.error) console.error("Saving song rights failed:", savedRights.error);

  // The label's default share of this artist's payout, added as an automatic
  // contributor split (paid by the Stripe webhook like any contributor).
  // Paid straight to the label's Stripe once it has one; until then it shows
  // with a "Copy payout link" like other contributors.
  if (labelLink && labelLink.labelSharePercent > 0) {
    const { data: label } = await admin
      .from("labels")
      .select("name, stripe_account_id")
      .eq("id", labelLink.labelId)
      .maybeSingle();
    const { error: splitError } = await admin.from("contributors").insert({
      track_id: inserted.id,
      name: label?.name ?? "Label",
      percentage: labelLink.labelSharePercent,
      publishing_info: "Label share",
      stripe_account_id: label?.stripe_account_id ?? null,
    });
    if (splitError) console.error("Adding the label split failed:", splitError.message);
  }

  // Mailing list: if the artist has "Email my fans when I release a song"
  // on (artists.notify_fans_on_release, default on), everyone on their list
  // who hasn't unsubscribed gets an email linking to the song's snippet page.
  // Best-effort — a mail problem never undoes the upload.
  if (input.notifyFans !== false) try {
    const { data: artistRow } = await admin
      .from("artists")
      .select("notify_fans_on_release, mailing_list_enabled, profiles ( display_name )")
      .eq("id", input.artistId)
      .maybeSingle();
    if (artistRow && (artistRow as any).notify_fans_on_release !== false) {
      const { data: fans } = await admin
        .from("artist_fans")
        .select("fan_email, unsubscribe_token")
        .eq("artist_id", input.artistId)
        .is("unsubscribed_at", null);
      if (fans && fans.length > 0) {
        const profile: any = Array.isArray((artistRow as any).profiles)
          ? (artistRow as any).profiles[0]
          : (artistRow as any).profiles;
        const site = siteOrigin();
        const result = await sendNewReleaseEmails({
          fans: fans.map((f: any) => ({ email: f.fan_email, unsubscribeToken: f.unsubscribe_token })),
          artistName: profile?.display_name?.trim() || "An artist you follow",
          trackTitle: input.title,
          coverUrl: input.coverUrl || DEFAULT_TRACK_COVER_URL,
          songUrl: `${site}/s/${inserted.id}`,
          siteUrl: site,
          isPreorder: Boolean(release.releaseAt),
        });
        console.log(`[release email] ${input.title}: sent ${result.sent}, failed ${result.failed}`);
      }
    }
  } catch (mailErr: any) {
    console.error("New-release emails failed:", mailErr?.message);
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/catalog");
  revalidatePath("/dashboard/label");
  // The new id lets the upload form send the artist straight to this song
  // in their Catalog, with a "your song is uploaded" confirmation.
  return { status: "published", trackId: inserted.id };
}

// ---------------------------------------------------------------------------
// Whole-album upload (app/dashboard/AlbumUploadForm.tsx).
//
// The browser uploads and publishes each song with publishTrack() above
// (notifyFans: false, so fans don't get one email per song), then calls this
// once with the published track ids, in album order, to create the album
// with its cover and price and send the mailing list one "new album" email.
// ---------------------------------------------------------------------------

// Same bounds as app/actions/albums.ts.
const MIN_ALBUM_PRICE_CENTS = 100;
const MAX_ALBUM_PRICE_CENTS = 10000;

export type FinishAlbumUploadInput = {
  artistId: string;
  title: string;
  priceCents: number;
  coverUrl: string | null;
  trackIds: string[];
};

export async function finishAlbumUpload(
  input: FinishAlbumUploadInput
): Promise<{ albumId?: string; error?: string }> {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "You need to be logged in." };

  const admin = createServiceRoleClient();
  const { data: artist } = await admin
    .from("artists")
    .select("id, notify_fans_on_release, profiles ( display_name )")
    .eq("id", input.artistId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!artist) return { error: "That artist account doesn't match your login." };

  const title = input.title?.trim();
  if (!title) return { error: "Give your album a title." };
  if (
    !Number.isFinite(input.priceCents) ||
    input.priceCents < MIN_ALBUM_PRICE_CENTS ||
    input.priceCents > MAX_ALBUM_PRICE_CENTS
  ) {
    return {
      error: `Album price must be between $${(MIN_ALBUM_PRICE_CENTS / 100).toFixed(2)} and $${(
        MAX_ALBUM_PRICE_CENTS / 100
      ).toFixed(2)}.`,
    };
  }

  const trackIds = Array.from(new Set((input.trackIds ?? []).filter((id) => typeof id === "string")));
  if (trackIds.length === 0) return { error: "None of the songs were released, so there's no album to make." };
  const { data: owned } = await admin.from("tracks").select("id").eq("artist_id", artist.id).in("id", trackIds);
  if ((owned ?? []).length !== trackIds.length) {
    return { error: "One or more songs don't belong to your account." };
  }

  const { data: album, error } = await admin
    .from("albums")
    .insert({
      artist_id: artist.id,
      title,
      price_cents: Math.round(input.priceCents),
      cover_url: input.coverUrl || DEFAULT_TRACK_COVER_URL,
    })
    .select("id")
    .single();
  if (error || !album) return { error: `Creating the album failed: ${error?.message ?? "unknown error"}` };

  const { error: linkError } = await admin
    .from("album_tracks")
    .insert(trackIds.map((trackId, index) => ({ album_id: album.id, track_id: trackId, track_order: index })));
  if (linkError) {
    await admin.from("albums").delete().eq("id", album.id);
    return { error: `Adding songs to the album failed: ${linkError.message}` };
  }

  // One "new album" email to the mailing list. Best-effort.
  if ((artist as any).notify_fans_on_release !== false) {
    try {
      const { data: fans } = await admin
        .from("artist_fans")
        .select("fan_email, unsubscribe_token")
        .eq("artist_id", artist.id)
        .is("unsubscribed_at", null);
      if (fans && fans.length > 0) {
        const profile: any = Array.isArray((artist as any).profiles)
          ? (artist as any).profiles[0]
          : (artist as any).profiles;
        const site = siteOrigin();
        const result = await sendNewReleaseEmails({
          fans: fans.map((f: any) => ({ email: f.fan_email, unsubscribeToken: f.unsubscribe_token })),
          artistName: profile?.display_name?.trim() || "An artist you follow",
          trackTitle: title,
          coverUrl: input.coverUrl || DEFAULT_TRACK_COVER_URL,
          songUrl: `${site}/artists/${artist.id}#album-${album.id}`,
          siteUrl: site,
          isPreorder: false,
          kind: "album",
        });
        console.log(`[release email] album ${title}: sent ${result.sent}, failed ${result.failed}`);
      }
    } catch (mailErr: any) {
      console.error("New-album emails failed:", mailErr?.message);
    }
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/library");
  revalidatePath("/dashboard/catalog");
  revalidatePath("/");
  revalidatePath(`/artists/${artist.id}`);
  return { albumId: album.id };
}
