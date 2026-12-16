"use client";
import { generatePreviewClip } from "@/lib/generatePreviewClip";
import { generateAudioFingerprint } from "@/lib/fingerprint/generateFingerprint";
import { publishTrack } from "@/app/actions/upload";
import { suggestGenre } from "@/app/actions/genres";

import { useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useRouter } from "next/navigation";
import { MAX_CUSTOM_TAG_LENGTH, COVERS_GENRE, subgenresFor, MAX_GENRE_SUGGESTION_LENGTH } from "@/lib/genres";
import { AI_DISCLOSURE_LEVELS, RIGHTS_ATTESTATION_TEXT, type AiDisclosureLevel } from "@/lib/aiDisclosure";
import { extractEmbeddedArtwork, type EmbeddedArtwork } from "@/lib/extractEmbeddedArtwork";
import { DEFAULT_TRACK_COVER_URL } from "@/lib/defaultCover";
import CollapsibleSection from "@/app/CollapsibleSection";
import SongwriterFields from "./SongwriterFields";
import { blankRights, cleanSongRights, type SongRightsInput } from "@/lib/songRights";
import { licenseFileError, uploadLicense } from "@/lib/uploadLicense";
import { MOODS, RADIO_OPT_IN_TEXT, RADIO_EXCLUDED_GENRES } from "@/lib/radio";
import { AUDIO_ACCEPT, isAudioFile, safeFileName, uploadWithProgress, friendlyUploadError } from "@/lib/uploadFile";

// Fixed price menu — matches ALLOWED_TRACK_PRICE_CENTS in
// app/actions/tracks.ts, which is what actually enforces this server-side.
const TRACK_PRICE_OPTIONS = ["3.00", "4.00", "5.00"];

// Largest audio file Fyby accepts, in MB. Supabase's free plan caps every
// upload at 50 MB; on a paid plan raise the project's global file size limit
// in Supabase (Storage -> Settings) and set NEXT_PUBLIC_MAX_AUDIO_MB in Vercel
// to match. Checked here so an artist gets a clear message instead of a
// failed upload partway through a big WAV.
const MAX_AUDIO_MB = Number(process.env.NEXT_PUBLIC_MAX_AUDIO_MB) || 50;

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function tooBigMessage(file: File): string {
  return `This file is ${formatMb(file.size)}. The limit is ${MAX_AUDIO_MB} MB. For a WAV, export it at 44.1 kHz / 16-bit, or upload a high-quality MP3 (320 kbps).`;
}

function extensionForMime(mime: string): string {
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  return "jpg";
}

export default function UploadForm({
  artistId,
  allGenres,
  embedded = false,
  profilePhotoUrl = null,
  afterPublishHref,
  labels = [],
  defaultLabelId = "",
  returnTo,
  isAiArtist = false,
}: {
  artistId: string;
  allGenres: string[];
  // The new-artist wizard (app/welcome) shows the form open, without the
  // collapsible "Release a track" wrapper, and moves on to its next step
  // after publishing instead of the catalog.
  embedded?: boolean;
  // Offered as a one-tap cover ("use my profile photo") for artists who
  // don't have cover art yet.
  profilePhotoUrl?: string | null;
  afterPublishHref?: string;
  // Fyby Label Accounts (app/dashboard/label/page.tsx): labels this song
  // can be released under, the one picked by default, and where to go after
  // publishing (instead of the artist's own Catalog).
  labels?: { id: string; name: string }[];
  defaultLabelId?: string;
  returnTo?: string;
  isAiArtist?: boolean;
}) {
  const [labelId, setLabelId] = useState(defaultLabelId);
  const [title, setTitle] = useState("");
  const [price, setPrice] = useState("5.00");
  const [genre, setGenre] = useState("");
  const [subgenre, setSubgenre] = useState("");
  const [customTag, setCustomTag] = useState("");
    const [lyrics, setLyrics] = useState("");
  const [suggestedGenre, setSuggestedGenre] = useState("");
  const [suggestingGenre, setSuggestingGenre] = useState(false);
  const [suggestGenreMessage, setSuggestGenreMessage] = useState<string | null>(null);
  const [aiDisclosure, setAiDisclosure] = useState<AiDisclosureLevel>(isAiArtist ? "ai_generated" : "human");
  const [explicit, setExplicit] = useState(false);
  const [releaseDate, setReleaseDate] = useState("");
  const [radioOptIn, setRadioOptIn] = useState(false);
  const [mood, setMood] = useState("");
  const [rightsAttested, setRightsAttested] = useState(false);
  const [rights, setRights] = useState<SongRightsInput>(blankRights);
  const [licenseFile, setLicenseFile] = useState<File | null>(null);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [useProfilePhoto, setUseProfilePhoto] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadStep, setUploadStep] = useState<string | null>(null);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flagged, setFlagged] = useState<number | null>(null);
  // Artwork Fyby found already embedded in the audio file's own tags (see
  // lib/extractEmbeddedArtwork.ts) — offered as a one-click "use this"
  // instead of making the artist upload it again separately.
  const [embeddedArtwork, setEmbeddedArtwork] = useState<EmbeddedArtwork | null>(null);
  const [checkingArtwork, setCheckingArtwork] = useState(false);
  const router = useRouter();

  // Only the fixed base genres carry subgenres (see lib/genres.ts's
  // SUBGENRES map) — an admin-approved suggestion never has any.
  const subgenreOptions = useMemo(() => subgenresFor(genre), [genre]);

  function handleGenreChange(value: string) {
    setGenre(value);
    setSubgenre(""); // last genre's subgenre almost never applies to the new one
    // Keep the genre and "Who wrote this song?" in step on covers.
    if (value === COVERS_GENRE) setRights((r) => ({ ...r, writing: "cover" }));
    else setRights((r) => (r.writing === "cover" ? { ...r, writing: "" } : r));
  }

  function handleRightsChange(next: SongRightsInput) {
    if (next.writing === "cover" && genre !== COVERS_GENRE) {
      setGenre(COVERS_GENRE);
      setSubgenre("");
    } else if (next.writing !== "cover" && genre === COVERS_GENRE) {
      setGenre("");
    }
    setRights(next);
  }

  async function handleSuggestGenre() {
    const name = suggestedGenre.trim();
    if (!name) return;
    setSuggestingGenre(true);
    setSuggestGenreMessage(null);
    const formData = new FormData();
    formData.set("name", name);
    const result = await suggestGenre(formData);
    setSuggestingGenre(false);
    if (result.error) {
      setSuggestGenreMessage(result.error);
      return;
    }
    setSuggestedGenre("");
    setSuggestGenreMessage("Thanks — sent to the team for review.");
  }

  async function handleAudioChange(file: File | null) {
    setEmbeddedArtwork(null);
    if (file && !isAudioFile(file)) {
      setAudioFile(null);
      setError(`"${file.name}" isn't an audio file. Choose a WAV, MP3, M4A, AIFF or FLAC.`);
      return;
    }
    setAudioFile(file);
    if (!file) return;
    if (file.size > MAX_AUDIO_MB * 1024 * 1024) {
      setError(tooBigMessage(file));
      return;
    }
    setError(null);

    setCheckingArtwork(true);
    try {
      const found = await extractEmbeddedArtwork(file);
      // Don't override artwork the artist already picked by hand.
      if (found && !coverFile) {
        setEmbeddedArtwork(found);
      }
    } finally {
      setCheckingArtwork(false);
    }
  }

  function acceptEmbeddedArtwork() {
    if (!embeddedArtwork) return;
    const ext = extensionForMime(embeddedArtwork.mimeType);
    setCoverFile(new File([embeddedArtwork.blob], `embedded-cover.${ext}`, { type: embeddedArtwork.mimeType }));
    setEmbeddedArtwork(null);
  }

  function declineEmbeddedArtwork() {
    setEmbeddedArtwork(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFlagged(null);

    if (!audioFile) {
      setError("Please choose an audio file.");
      return;
    }
    if (audioFile.size > MAX_AUDIO_MB * 1024 * 1024) {
      setError(tooBigMessage(audioFile));
      return;
    }

    const priceCents = Math.round(parseFloat(price) * 100);
    if (isNaN(priceCents) || priceCents < 0) {
      setError("Please enter a valid price.");
      return;
    }

    if (!rightsAttested) {
      setError("Please confirm you own the rights to this track before releasing.");
      return;
    }

    const checkedRights = cleanSongRights(rights, { aiGenerated: aiDisclosure === "ai_generated" });
    const rightsProblem = "error" in checkedRights ? checkedRights.error : licenseFileError(licenseFile);
    if (rightsProblem) {
      setError(rightsProblem);
      return;
    }

    setUploading(true);
    const supabase = createClient();
    // Set once the song is live, so the form keeps its "Uploaded!" status
    // showing while the page moves to the Catalog instead of flashing back.
    let published = false;

    try {
      // Fingerprint the file up front, before any storage upload — if it
      // turns out to be a duplicate, publishTrack() below will flag it
      // instead of inserting a track row, but we still needed the audio
      // file uploaded so the artist (and, on the admin review page, a human
      // reviewer) can actually listen to what got flagged.
      let fingerprint = "";
      let fingerprintDuration = 0;
      try {
        const result = await generateAudioFingerprint(audioFile);
        fingerprint = result.fingerprint;
        fingerprintDuration = result.durationSeconds;
      } catch (fingerprintErr) {
        console.error("Fingerprint generation failed:", fingerprintErr);
        // Fall through with an empty fingerprint — publishTrack() will just
        // publish without a duplicate check rather than block a legitimate
        // upload over a client-side analysis failure (e.g. an unsupported
        // codec Web Audio can't decode for analysis but Supabase Storage is
        // happy to store).
      }

      // Upload audio into the private "track-audio" bucket — we store the
      // storage *path*, not a URL, since there's no public URL to have. The
      // track only becomes playable via a signed URL minted after a
      // verified purchase (see app/success/page.tsx) or for the owning
      // artist (see app/dashboard/page.tsx). Path convention:
      // <artist_id>/<timestamp>-<filename>, matched by the storage RLS
      // policies in supabase/schema.sql.
      // safeFileName(): iPhone names often carry curly apostrophes, and
      // accents/emoji in titles make Supabase reject the path outright.
      const audioPath = `${artistId}/${Date.now()}-${safeFileName(audioFile.name, "track")}`;
      setUploadStep("Uploading your song");
      setUploadPercent(0);
      await uploadWithProgress(supabase, "track-audio", audioPath, audioFile, setUploadPercent);
      setUploadStep("Making the preview clip");

      let previewUrl: string | null = null;
      try {
        const previewBlob = await generatePreviewClip(audioFile);
        const previewPath = `${artistId}/${Date.now()}-preview.wav`;
        const { error: previewError } = await supabase.storage
          .from("track-previews")
          .upload(previewPath, previewBlob);

        if (previewError) {
          console.error("Preview upload failed:", previewError.message);
        } else {
          previewUrl = supabase.storage.from("track-previews").getPublicUrl(previewPath).data.publicUrl;
        }
      } catch (previewErr) {
        console.error("Preview clip generation failed:", previewErr);
      }

      // Cover art goes in the separate *public* "track-covers" bucket — fine
      // to serve directly, unlike the paid audio.
      let coverUrl: string | null = null;
      if (coverFile) {
        setUploadStep("Uploading cover art");
        const coverPath = `${artistId}/${Date.now()}-${safeFileName(coverFile.name, "cover")}`;
        const { error: coverError } = await supabase.storage
          .from("track-covers")
          .upload(coverPath, coverFile);

        if (coverError) throw new Error(`Cover upload failed: ${friendlyUploadError(0, coverError.message)}`);

        coverUrl = supabase.storage.from("track-covers").getPublicUrl(coverPath).data.publicUrl;
      } else if (useProfilePhoto && profilePhotoUrl) {
        // Already public in the "artist-photos" bucket, so no re-upload.
        coverUrl = profilePhotoUrl;
      }

      let licensePath: string | null = null;
      if (licenseFile) {
        setUploadStep("Uploading your license");
        licensePath = await uploadLicense(supabase, artistId, licenseFile);
      }

      setUploadStep("Publishing");
      // The actual `tracks` row insert happens server-side in publishTrack()
      // so the duplicate-fingerprint check can't be bypassed by a client
      // that just skips calling it.
      const result = await publishTrack({
        artistId,
        title,
        priceCents,
        audioPath,
        coverUrl,
        previewUrl,
        fingerprint,
        fingerprintDuration,
        genre: genre || null,
        subgenre: subgenre || null,
        customTag: customTag || null,
        aiDisclosure,
        explicit,
        rightsAttested,
        radioOptIn: radioOptIn && !RADIO_EXCLUDED_GENRES.includes(genre),
        mood: mood || null,
            lyrics: lyrics.trim() || null,
        releaseDate: releaseDate || null,
        labelId: labelId || null,
        rights: { ...rights, licensePath },
      });

      if (result.status === "error") {
        throw new Error(result.message);
      }

      if (result.status === "flagged") {
        setFlagged(result.similarity);
        setUploading(false);
        return;
      }

      setTitle("");
      setPrice("5.00");
      setGenre("");
      setSubgenre("");
      setCustomTag("");
          setLyrics("");
      setAiDisclosure(isAiArtist ? "ai_generated" : "human");
      setLabelId(defaultLabelId);
      setExplicit(false);
      setReleaseDate("");
      setRadioOptIn(false);
      setMood("");
      setRightsAttested(false);
      setRights(blankRights());
      setLicenseFile(null);
      setAudioFile(null);
      setCoverFile(null);
      setUseProfilePhoto(false);
      setEmbeddedArtwork(null);
      // Confirm the upload and take the artist to the Catalog, scrolled to
      // and highlighting the song they just released.
      setUploadStep("Uploaded! Taking you to your song");
      published = true;
      router.push(
        afterPublishHref ??
          (returnTo
            ? `${returnTo}${returnTo.includes("?") ? "&" : "?"}uploaded=${result.trackId}`
            : `/dashboard/catalog?uploaded=${result.trackId}#track-${result.trackId}`)
      );
      router.refresh();
    } catch (err: any) {
      setError(err.message ?? "Something went wrong.");
    } finally {
      if (!published) {
        setUploading(false);
        setUploadStep(null);
      }
    }
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleAudioChange(file);
  }

  // Errors print at the top of a long form — bring them into view so an
  // artist at the bottom (on a phone especially) actually sees why the
  // upload stopped.
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error || flagged !== null) errorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [error, flagged]);

  const form = (
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <p ref={errorRef} className={error ? "text-rust font-mono text-sm" : "hidden"}>{error}</p>

      {flagged !== null && (
        <p className="text-rust font-mono text-sm">
          This looks very similar to a track already on Fyby ({Math.round(flagged * 100)}% match) —
          it's been held for review instead of released. If this is a mistake (a re-upload of your
          own track, a false positive), reach out and we'll sort it out.
        </p>
      )}

      <div>
        <label className="block font-mono text-xs text-paper/60 mb-1">Title</label>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          className="w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper"
        />
      </div>

      {labels.length > 0 && (
        <div>
          <label htmlFor="release-label" className="block font-mono text-xs text-paper/60 mb-1">
            Release under label
          </label>
          <select
            id="release-label"
            value={labelId}
            onChange={(e) => setLabelId(e.target.value)}
            className="w-full bg-paper/5 border border-gold/40 rounded px-3 py-2 text-paper font-mono"
          >
            <option value="" className="bg-ink text-paper">
              No label
            </option>
            {labels.map((l) => (
              <option key={l.id} value={l.id} className="bg-ink text-paper">
                {l.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div>
        <label className="block font-mono text-xs text-paper/60 mb-1">Price (USD)</label>
        <select
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          className="w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper font-mono"
        >
          {TRACK_PRICE_OPTIONS.map((option) => (
            <option key={option} value={option} className="bg-ink text-paper">
              ${option}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label className="block font-mono text-xs text-paper/60 mb-1">Genre (optional)</label>
        <select
          value={genre}
          onChange={(e) => handleGenreChange(e.target.value)}
          className="w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper font-mono"
        >
          <option value="" className="bg-ink text-paper">
            No genre
          </option>
          {allGenres.map((g) => (
            <option key={g} value={g} className="bg-ink text-paper">
              {g}
            </option>
          ))}
        </select>
        {genre === COVERS_GENRE && (
          <p className="font-mono text-xs text-rust mt-1.5">
            Covers require crediting and paying the original songwriter(s)/producer(s). Release
            this track, then add them under Contributors on your dashboard with their royalty
            share — sales are blocked until you do.
          </p>
        )}

        <div className="mt-2 flex items-center gap-2">
          <input
            value={suggestedGenre}
            onChange={(e) => setSuggestedGenre(e.target.value)}
            maxLength={MAX_GENRE_SUGGESTION_LENGTH}
            placeholder="Don't see your genre? Suggest one..."
            className="flex-1 bg-paper/5 border border-paper/20 rounded px-3 py-1.5 text-paper text-sm"
          />
          <button
            type="button"
            onClick={handleSuggestGenre}
            disabled={suggestingGenre || !suggestedGenre.trim()}
            className="font-mono text-xs px-3 py-1.5 rounded border border-gold/40 text-gold hover:bg-gold/10 disabled:opacity-40 flex-shrink-0"
          >
            {suggestingGenre ? "Sending..." : "Suggest"}
          </button>
        </div>
        {suggestGenreMessage && (
          <p className="font-mono text-xs text-paper/60 mt-1">{suggestGenreMessage}</p>
        )}
      </div>

      {subgenreOptions.length > 0 && (
        <div>
          <label className="block font-mono text-xs text-paper/60 mb-1">Subgenre (optional)</label>
          <select
            value={subgenre}
            onChange={(e) => setSubgenre(e.target.value)}
            className="w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper font-mono"
          >
            <option value="" className="bg-ink text-paper">
              No subgenre
            </option>
            {subgenreOptions.map((sg) => (
              <option key={sg} value={sg} className="bg-ink text-paper">
                {sg}
              </option>
            ))}
          </select>
        </div>
      )}

      <div>
        <label className="block font-mono text-xs text-paper/60 mb-1">
          Your own tag (optional, one word or short phrase)
        </label>
        <input
          value={customTag}
          onChange={(e) => setCustomTag(e.target.value)}
          maxLength={MAX_CUSTOM_TAG_LENGTH}
          placeholder="e.g. lo-fi, worship, boom bap"
          className="w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper"
        />
      </div>

                  <div>
                              <label className="block font-mono text-xs text-paper/60 mb-1">Lyrics (optional)</label>
                              <textarea
                                              value={lyrics}
                                              onChange={(e) => setLyrics(e.target.value)}
                                              rows={8}
                                              placeholder="Paste or type the lyrics here -- shown to buyers alongside the credits."
                                              className="w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper font-mono text-sm"
                                            />
                            </div>

      <div>
        <label className="block font-mono text-xs text-paper/60 mb-1">
          Did AI play a part in making this track?
        </label>
        <select
          value={aiDisclosure}
          onChange={(e) => setAiDisclosure(e.target.value as AiDisclosureLevel)}
          required
          className="w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper font-mono"
        >
          {AI_DISCLOSURE_LEVELS.map((level) => (
            <option key={level.value} value={level.value} className="bg-ink text-paper">
              {level.label}
            </option>
          ))}
        </select>
        <p className="font-mono text-xs text-paper/50 mt-1.5">
          Answering "AI-Assisted" or "Fully AI-Generated" shows that label on the storefront —
          buyers can see it before purchasing.
        </p>
      </div>

      <label className="flex items-start gap-2 font-mono text-xs text-paper/70 border border-paper/15 rounded-lg px-3 py-2.5">
        <input
          type="checkbox"
          checked={explicit}
          onChange={(e) => setExplicit(e.target.checked)}
          className="mt-0.5"
        />
        <span>
          This track contains explicit or vulgar language. Checking this shows an{" "}
          <span className="text-rust">Explicit</span> label on the storefront, your artist page,
          and anywhere else this track is listed, so listeners know before they hit play.
        </span>
      </label>

      {/* Pre-orders (lib/preorder.ts): fans can buy now, the full song
          unlocks in their library on the release date. */}
      <div className="border border-paper/15 rounded-lg px-3 py-3">
        <label className="block font-mono text-xs text-paper/60 mb-1">
          Release date (optional — set a future date to sell this as a pre-order)
        </label>
        <input
          type="date"
          value={releaseDate}
          onChange={(e) => setReleaseDate(e.target.value)}
          className="w-full bg-ink border border-paper/20 rounded px-3 py-2 text-paper font-mono text-sm [color-scheme:dark]"
        />
        <p className="font-mono text-xs text-paper/50 mt-1.5">
          {releaseDate
            ? "Fans can pre-order now. The full song unlocks for every buyer at 12am Pacific on this date, and stays off Fyby Radio until then."
            : "Leave blank to release right away."}
        </p>
      </div>

      {/* Phase 10: Fyby Radio consent + mood (see lib/radio.ts). Covers are
          never offered for radio -- the songwriter's license isn't the
          artist's to give. */}
      <div className="border border-gold/30 bg-gold/5 rounded-lg px-3 py-3 flex flex-col gap-3">
        <div>
          <label className="block font-mono text-xs text-paper/60 mb-1">Mood (optional)</label>
          <select
            value={mood}
            onChange={(e) => setMood(e.target.value)}
            className="w-full bg-ink border border-paper/20 rounded px-3 py-2 text-paper font-mono text-sm"
          >
            <option value="">No mood</option>
            {MOODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <p className="font-mono text-xs text-paper/50 mt-1.5">
            Puts this track on the matching Fyby Radio mood station.
          </p>
        </div>
        {RADIO_EXCLUDED_GENRES.includes(genre) ? (
          <p className="font-mono text-xs text-paper/50">
            Covers can&apos;t play on Fyby Radio, since the original songwriter&apos;s license isn&apos;t yours to grant.
          </p>
        ) : (
          <label className="flex items-start gap-2 font-mono text-xs text-paper/70">
            <input
              type="checkbox"
              checked={radioOptIn}
              onChange={(e) => setRadioOptIn(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              <span className="text-gold">📻 </span>
              {RADIO_OPT_IN_TEXT}
            </span>
          </label>
        )}
      </div>

      <SongwriterFields
        value={rights}
        onChange={handleRightsChange}
        licenseFile={licenseFile}
        onLicenseFile={setLicenseFile}
        aiGenerated={aiDisclosure === "ai_generated"}
        disabled={uploading}
      />

      <label className="flex items-start gap-2 font-mono text-xs text-paper/70">
        <input
          type="checkbox"
          checked={rightsAttested}
          onChange={(e) => setRightsAttested(e.target.checked)}
          required
          className="mt-0.5"
        />
        <span>{RIGHTS_ATTESTATION_TEXT}</span>
      </label>

      <div>
        <label className="block font-mono text-xs text-paper/60 mb-1">
          Audio file (WAV, MP3, FLAC, AIFF or M4A · up to {MAX_AUDIO_MB} MB)
        </label>
        {/* Drop zone on computers; on phones the whole box is a tap target
            that opens the picker. Not `required` -- a dropped file never
            fills the hidden input, so handleSubmit() checks instead. */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={`relative rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors ${
            dragging ? "border-gold bg-gold/10" : "border-paper/25 hover:border-gold/60"
          }`}
        >
          <input
            type="file"
            accept={AUDIO_ACCEPT}
            onChange={(e) => {
              handleAudioChange(e.target.files?.[0] ?? null);
              e.target.value = ""; // lets the artist re-pick the same file after an error
            }}
            aria-label="Choose your song file"
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
          <p className="font-mono text-sm text-paper">
            {audioFile ? "Song ready ✓" : "Tap to choose your song"}
          </p>
          <p className="font-mono text-xs text-paper/50 mt-1 hidden sm:block">
            or drag and drop it here from your computer
          </p>
        </div>
        {audioFile && (
          <p
            className={`font-mono text-xs mt-1 ${
              audioFile.size > MAX_AUDIO_MB * 1024 * 1024 ? "text-rust" : "text-paper/50"
            }`}
          >
            {audioFile.name} · {formatMb(audioFile.size)}
          </p>
        )}
        {checkingArtwork && (
          <p className="font-mono text-xs text-paper/50 mt-1">Checking file for embedded artwork...</p>
        )}
        <details className="mt-2 font-mono text-xs text-paper/60">
          <summary className="cursor-pointer text-gold">Can&apos;t find your song on your phone?</summary>
          <div className="mt-2 flex flex-col gap-1.5 pl-1">
            <p>Your phone can only send songs saved in its Files (iPhone) or Downloads (Android). To get a song there:</p>
            <p>• <span className="text-paper">From a computer:</span> AirDrop it to your iPhone and tap &quot;Save to Files&quot;, or put it in Google Drive, Dropbox or iCloud Drive — those show up when you tap Browse.</p>
            <p>• <span className="text-paper">From email or a text:</span> open the attachment, tap the Share button, then &quot;Save to Files&quot;.</p>
            <p>• <span className="text-paper">From Voice Memos:</span> tap the memo, tap Share, then &quot;Save to Files&quot;.</p>
            <p>Songs in Apple Music or iTunes can&apos;t be uploaded — Apple locks that library. Use your own original file.</p>
          </div>
        </details>
      </div>

      {embeddedArtwork && (
        <div className="flex items-center gap-4 border border-gold/40 bg-gold/5 rounded-lg px-4 py-3">
          <div className="w-14 h-14 rounded bg-paper/10 flex-shrink-0 overflow-hidden">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={URL.createObjectURL(embeddedArtwork.blob)}
              alt=""
              className="w-full h-full object-cover"
            />
          </div>
          <div className="flex-1">
            <p className="font-mono text-xs text-paper">
              We found artwork already attached to this song file — use it as the cover?
            </p>
            <div className="flex gap-3 mt-2">
              <button
                type="button"
                onClick={acceptEmbeddedArtwork}
                className="font-mono text-xs px-3 py-1.5 rounded bg-gold text-ink font-medium hover:opacity-90"
              >
                Use this artwork
              </button>
              <button
                type="button"
                onClick={declineEmbeddedArtwork}
                className="font-mono text-xs px-3 py-1.5 rounded border border-paper/20 hover:bg-paper/10"
              >
                No, I'll upload my own
              </button>
            </div>
          </div>
        </div>
      )}

      <div>
        <label className="block font-mono text-xs text-paper/60 mb-1">Cover art</label>
        <div className="flex items-center gap-4">
          <div className="w-20 h-20 rounded bg-paper/10 flex-shrink-0 overflow-hidden border border-paper/15">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={coverFile ? URL.createObjectURL(coverFile) : useProfilePhoto && profilePhotoUrl ? profilePhotoUrl : DEFAULT_TRACK_COVER_URL}
              alt=""
              className="w-full h-full object-cover"
            />
          </div>
          <div className="flex-1 border border-dashed border-paper/25 rounded-lg px-4 py-3">
            {coverFile ? (
              <div className="flex items-center justify-between gap-3">
                <p className="font-mono text-xs text-paper/70 truncate">{coverFile.name}</p>
                <button
                  type="button"
                  onClick={() => setCoverFile(null)}
                  className="font-mono text-xs text-rust hover:underline flex-shrink-0"
                >
                  Remove
                </button>
              </div>
            ) : useProfilePhoto && profilePhotoUrl ? (
              <div className="flex items-center justify-between gap-3">
                <p className="font-mono text-xs text-paper/70">Using your profile photo as the cover.</p>
                <button
                  type="button"
                  onClick={() => setUseProfilePhoto(false)}
                  className="font-mono text-xs text-rust hover:underline flex-shrink-0"
                >
                  Remove
                </button>
              </div>
            ) : (
              <>
                <p className="font-mono text-xs text-paper/60 mb-2">
                  Upload square artwork (3000 × 3000 pixels is ideal){profilePhotoUrl ? ", use your profile photo," : ""} or
                  leave blank for the default Fyby cover.
                </p>
                {profilePhotoUrl && (
                  <button
                    type="button"
                    onClick={() => setUseProfilePhoto(true)}
                    className="mb-2 font-mono text-xs px-3 py-1.5 rounded border border-gold/40 text-gold hover:bg-gold/10"
                  >
                    Use my profile photo as the cover
                  </button>
                )}
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => setCoverFile(e.target.files?.[0] ?? null)}
                  className="w-full text-paper font-mono text-xs file:mr-3 file:px-3 file:py-1.5 file:rounded file:border-0 file:bg-gold file:text-ink file:font-mono file:text-xs file:font-medium file:cursor-pointer hover:file:opacity-90"
                />
              </>
            )}
          </div>
        </div>
      </div>

      <button
        type="submit"
        disabled={uploading}
        className="mt-2 bg-gold text-ink font-mono text-base font-medium rounded-lg px-6 py-3.5 hover:opacity-90 disabled:opacity-50"
      >
        {uploading ? "Releasing..." : "Release"}
      </button>
      {uploading && uploadStep && (
        <div className="-mt-1">
          <p className="font-mono text-xs text-paper/60 mb-1">
            {uploadStep}
            {uploadStep === "Uploading your song" ? ` · ${uploadPercent}%` : "..."}
          </p>
          {uploadStep === "Uploading your song" && (
            <div className="h-1.5 rounded bg-paper/10 overflow-hidden">
              <div className="h-full bg-gold transition-all" style={{ width: `${uploadPercent}%` }} />
            </div>
          )}
          <p className="font-mono text-xs text-paper/40 mt-1">Keep this page open until it finishes.</p>
        </div>
      )}
      </form>
  );

  if (embedded) return form;
  return <CollapsibleSection title="Release a track">{form}</CollapsibleSection>;
}
