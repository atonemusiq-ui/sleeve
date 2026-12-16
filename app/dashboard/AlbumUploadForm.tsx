"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { generatePreviewClip } from "@/lib/generatePreviewClip";
import { generateAudioFingerprint } from "@/lib/fingerprint/generateFingerprint";
import { publishTrack, finishAlbumUpload } from "@/app/actions/upload";
import CollapsibleSection from "@/app/CollapsibleSection";
import SongwriterFields from "./SongwriterFields";
import { blankRights, cleanSongRights, type SongRightsInput } from "@/lib/songRights";
import { licenseFileError, uploadLicense } from "@/lib/uploadLicense";
import { COVERS_GENRE, subgenresFor } from "@/lib/genres";
import { AI_DISCLOSURE_LEVELS, RIGHTS_ATTESTATION_TEXT, type AiDisclosureLevel } from "@/lib/aiDisclosure";
import { RADIO_OPT_IN_TEXT, RADIO_EXCLUDED_GENRES } from "@/lib/radio";
import { DEFAULT_TRACK_COVER_URL } from "@/lib/defaultCover";
import { AUDIO_ACCEPT, isAudioFile, safeFileName, uploadWithProgress, friendlyUploadError } from "@/lib/uploadFile";

// Upload a whole album in one go: several audio files, one cover, one album
// title and price. Each song goes through the same pipeline as a single
// upload (UploadForm.tsx): fingerprint -> audio upload -> preview clip ->
// publishTrack() (duplicate check + insert, server side). Then
// finishAlbumUpload() bundles the released songs into the album and sends
// the mailing list a single "new album" email.
//
// A song that fails or is held as a possible duplicate is skipped and listed
// at the end; the rest still release and the album is made from them.

// Same menus/limits as UploadForm.tsx and AlbumManager.tsx.
const TRACK_PRICE_OPTIONS = ["3.00", "4.00", "5.00"];
const MAX_AUDIO_MB = Number(process.env.NEXT_PUBLIC_MAX_AUDIO_MB) || 50;
const MAX_ALBUM_SONGS = 30;
const FULL_ALBUM_TRACK_COUNT = 12;

type AlbumSong = { key: string; file: File; title: string; explicit: boolean };
type Skipped = { title: string; reason: string };

// "03 - My Song (Final).wav" -> "My Song (Final)"
function titleFromFileName(name: string): string {
  const base = name.replace(/\.[^.]+$/, "");
  const cleaned = base
    .replace(/^\s*\d{1,3}\s*[-_.)]\s*/, "")
    .replace(/_/g, " ")
    .trim();
  return cleaned || base;
}

function suggestedAlbumPrice(count: number): string {
  return count >= FULL_ALBUM_TRACK_COUNT ? "17.00" : "8.00";
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function AlbumUploadForm({ artistId, allGenres }: { artistId: string; allGenres: string[] }) {
  const router = useRouter();
  const [albumTitle, setAlbumTitle] = useState("");
  const [albumPrice, setAlbumPrice] = useState("");
  const [songPrice, setSongPrice] = useState("5.00");
  const [genre, setGenre] = useState("");
  const [subgenre, setSubgenre] = useState("");
  const [aiDisclosure, setAiDisclosure] = useState<AiDisclosureLevel>("human");
  const [radioOptIn, setRadioOptIn] = useState(false);
  const [rightsAttested, setRightsAttested] = useState(false);
  const [rights, setRights] = useState<SongRightsInput>(blankRights);
  const [licenseFile, setLicenseFile] = useState<File | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [songs, setSongs] = useState<AlbumSong[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [percent, setPercent] = useState(0);
  const [skipped, setSkipped] = useState<Skipped[]>([]);

  const subgenreOptions = useMemo(() => subgenresFor(genre), [genre]);
  const coverPreview = useMemo(() => (coverFile ? URL.createObjectURL(coverFile) : null), [coverFile]);

  const songPriceCents = Math.round(parseFloat(songPrice) * 100);
  const albumPriceValue = albumPrice || (songs.length > 0 ? suggestedAlbumPrice(songs.length) : "");
  const albumPriceCents = Math.round(parseFloat(albumPriceValue) * 100);
  const separately = songs.length * songPriceCents;
  const savings = separately - albumPriceCents;

  // Keep the genre and "Who wrote these songs?" in step on covers.
  function handleGenreChange(next: string) {
    setGenre(next);
    setSubgenre("");
    if (next === COVERS_GENRE) setRights((r) => ({ ...r, writing: "cover" }));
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

  function addFiles(list: FileList | File[] | null) {
    if (!list) return;
    const files = Array.from(list);
    const bad = files.filter((f) => !isAudioFile(f));
    const tooBig = files.filter((f) => isAudioFile(f) && f.size > MAX_AUDIO_MB * 1024 * 1024);
    const good = files.filter((f) => isAudioFile(f) && f.size <= MAX_AUDIO_MB * 1024 * 1024);
    const messages: string[] = [];
    if (bad.length) messages.push(`${bad.map((f) => `"${f.name}"`).join(", ")} isn't an audio file.`);
    if (tooBig.length)
      messages.push(
        `${tooBig.map((f) => `"${f.name}" (${formatMb(f.size)})`).join(", ")} is over the ${MAX_AUDIO_MB} MB limit. Export WAVs at 44.1 kHz / 16-bit, or use a 320 kbps MP3.`
      );
    setSongs((prev) => {
      // Files picked together arrive in name order, which is track order
      // for "01 ...", "02 ..." style names.
      const sorted = [...good].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      const room = MAX_ALBUM_SONGS - prev.length;
      if (sorted.length > room) messages.push(`An album can have up to ${MAX_ALBUM_SONGS} songs.`);
      return [
        ...prev,
        ...sorted.slice(0, Math.max(room, 0)).map((file) => ({
          key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`,
          file,
          title: titleFromFileName(file.name),
          explicit: false,
        })),
      ];
    });
    setError(messages.length ? messages.join(" ") : null);
  }

  function updateSong(key: string, patch: Partial<AlbumSong>) {
    setSongs((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  }

  function moveSong(index: number, delta: number) {
    setSongs((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function removeSong(key: string) {
    setSongs((prev) => prev.filter((s) => s.key !== key));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSkipped([]);

    if (!albumTitle.trim()) return setError("Give your album a title.");
    if (songs.length < 2) return setError("Add at least 2 songs. For a single song, use Release a track above.");
    const untitled = songs.find((s) => !s.title.trim());
    if (untitled) return setError(`Give every song a title ("${untitled.file.name}" is blank).`);
    if (!Number.isFinite(albumPriceCents) || albumPriceCents < 100 || albumPriceCents > 10000) {
      return setError("Album price must be between $1.00 and $100.00.");
    }
    if (!rightsAttested) return setError("Please confirm you own the rights to these songs before releasing.");

    const checkedRights = cleanSongRights(rights, { aiGenerated: aiDisclosure === "ai_generated" });
    const rightsProblem = "error" in checkedRights ? checkedRights.error : licenseFileError(licenseFile);
    if (rightsProblem) return setError(rightsProblem);

    setUploading(true);
    const supabase = createClient();
    const released: string[] = [];
    const skippedSongs: Skipped[] = [];
    let done = false;

    try {
      // One cover for the album and every song on it.
      let coverUrl: string | null = null;
      if (coverFile) {
        setStatus("Uploading album cover");
        const coverPath = `${artistId}/${Date.now()}-${safeFileName(coverFile.name, "cover")}`;
        const { error: coverError } = await supabase.storage.from("track-covers").upload(coverPath, coverFile);
        if (coverError) throw new Error(`Cover upload failed: ${friendlyUploadError(0, coverError.message)}`);
        coverUrl = supabase.storage.from("track-covers").getPublicUrl(coverPath).data.publicUrl;
      }

      let licensePath: string | null = null;
      if (licenseFile) {
        setStatus("Uploading your license");
        licensePath = await uploadLicense(supabase, artistId, licenseFile);
      }

      for (let i = 0; i < songs.length; i++) {
        const song = songs[i];
        const label = `Song ${i + 1} of ${songs.length}: "${song.title.trim()}"`;
        try {
          setStatus(`${label} · checking`);
          let fingerprint = "";
          let fingerprintDuration = 0;
          try {
            const fp = await generateAudioFingerprint(song.file);
            fingerprint = fp.fingerprint;
            fingerprintDuration = fp.durationSeconds;
          } catch (fpErr) {
            console.error("Fingerprint generation failed:", fpErr);
          }

          const audioPath = `${artistId}/${Date.now()}-${safeFileName(song.file.name, "track")}`;
          setStatus(`${label} · uploading`);
          setPercent(0);
          await uploadWithProgress(supabase, "track-audio", audioPath, song.file, setPercent);

          setStatus(`${label} · making the preview`);
          let previewUrl: string | null = null;
          try {
            const previewBlob = await generatePreviewClip(song.file);
            const previewPath = `${artistId}/${Date.now()}-preview.wav`;
            const { error: previewError } = await supabase.storage.from("track-previews").upload(previewPath, previewBlob);
            if (!previewError) {
              previewUrl = supabase.storage.from("track-previews").getPublicUrl(previewPath).data.publicUrl;
            }
          } catch (previewErr) {
            console.error("Preview clip generation failed:", previewErr);
          }

          setStatus(`${label} · releasing`);
          const result = await publishTrack({
            artistId,
            title: song.title.trim(),
            priceCents: songPriceCents,
            audioPath,
            coverUrl,
            previewUrl,
            fingerprint,
            fingerprintDuration,
            genre: genre || null,
            subgenre: subgenre || null,
            customTag: null,
            aiDisclosure,
            explicit: song.explicit,
            rightsAttested,
            radioOptIn: radioOptIn && !RADIO_EXCLUDED_GENRES.includes(genre),
            mood: null,
            lyrics: null,
            releaseDate: null,
            notifyFans: false,
            rights: { ...rights, licensePath },
          });

          if (result.status === "published") {
            released.push(result.trackId);
          } else if (result.status === "flagged") {
            skippedSongs.push({
              title: song.title.trim(),
              reason: `held for review: it's a ${Math.round(result.similarity * 100)}% match to a song already on Fyby`,
            });
          } else {
            skippedSongs.push({ title: song.title.trim(), reason: result.message });
          }
        } catch (songErr: any) {
          skippedSongs.push({ title: song.title.trim(), reason: songErr?.message ?? "upload failed" });
        }
      }

      setSkipped(skippedSongs);
      if (released.length === 0) {
        throw new Error("None of the songs could be released, so the album wasn't created.");
      }

      setStatus("Creating your album");
      const finished = await finishAlbumUpload({
        artistId,
        title: albumTitle.trim(),
        priceCents: albumPriceCents,
        coverUrl,
        trackIds: released,
      });
      if (finished.error) throw new Error(finished.error);

      if (skippedSongs.length === 0) {
        setStatus("Album released! Taking you to your catalog");
        done = true;
        router.push("/dashboard/catalog");
      } else {
        // Stay here so the artist sees which songs didn't make it.
        setStatus(
          `Album released with ${released.length} of ${songs.length} songs. The songs below weren't added.`
        );
        setSongs([]);
        router.refresh();
      }
    } catch (err: any) {
      setError(err?.message ?? "Something went wrong.");
      setStatus(null);
    } finally {
      if (!done) setUploading(false);
    }
  }

  return (
    <CollapsibleSection title="Upload a whole album">
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <p className="font-mono text-xs text-paper/60">
          Pick all your songs at once. Every song goes on sale on its own, and fans can also buy the whole
          album at the album price.
        </p>

        {error && <p className="text-rust font-mono text-sm">{error}</p>}

        <div>
          <label className="block font-mono text-xs text-paper/60 mb-1">Album title</label>
          <input
            value={albumTitle}
            onChange={(e) => setAlbumTitle(e.target.value)}
            className="w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper"
          />
        </div>

        {/* Songs */}
        <div>
          <label className="block font-mono text-xs text-paper/60 mb-1">
            Songs (WAV, MP3, FLAC, AIFF or M4A · up to {MAX_AUDIO_MB} MB each)
          </label>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              addFiles(e.dataTransfer.files);
            }}
            className={`relative rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors ${
              dragging ? "border-gold bg-gold/10" : "border-paper/25 hover:border-gold/60"
            }`}
          >
            <input
              type="file"
              multiple
              accept={AUDIO_ACCEPT}
              disabled={uploading}
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = "";
              }}
              aria-label="Choose your album's songs"
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
            <p className="font-mono text-sm text-paper">
              {songs.length ? `${songs.length} song${songs.length === 1 ? "" : "s"} added · tap to add more` : "Tap to choose your songs"}
            </p>
            <p className="font-mono text-xs text-paper/50 mt-1 hidden sm:block">
              or drag and drop them here. You can pick several at once.
            </p>
          </div>

          {songs.length > 0 && (
            <ol className="mt-3 flex flex-col gap-2">
              {songs.map((song, i) => (
                <li key={song.key} className="border border-paper/15 rounded-lg px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-paper/50 w-5 text-right flex-shrink-0">{i + 1}.</span>
                    <input
                      value={song.title}
                      onChange={(e) => updateSong(song.key, { title: e.target.value })}
                      disabled={uploading}
                      aria-label={`Title for song ${i + 1}`}
                      className="flex-1 min-w-0 bg-paper/5 border border-paper/20 rounded px-2 py-1.5 text-paper text-sm"
                    />
                    <div className="flex items-center gap-1 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => moveSong(i, -1)}
                        disabled={uploading || i === 0}
                        aria-label="Move up"
                        className="font-mono text-xs px-2 py-1 rounded border border-paper/20 disabled:opacity-30"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        onClick={() => moveSong(i, 1)}
                        disabled={uploading || i === songs.length - 1}
                        aria-label="Move down"
                        className="font-mono text-xs px-2 py-1 rounded border border-paper/20 disabled:opacity-30"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        onClick={() => removeSong(song.key)}
                        disabled={uploading}
                        aria-label="Remove"
                        className="font-mono text-xs px-2 py-1 rounded border border-rust/40 text-rust disabled:opacity-30"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                  <div className="pl-7 mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="font-mono text-[11px] text-paper/40 truncate max-w-full">
                      {song.file.name} · {formatMb(song.file.size)}
                    </span>
                    <label className="flex items-center gap-1.5 font-mono text-[11px] text-paper/70">
                      <input
                        type="checkbox"
                        checked={song.explicit}
                        disabled={uploading}
                        onChange={(e) => updateSong(song.key, { explicit: e.target.checked })}
                      />
                      Explicit
                    </label>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>

        {/* Pricing */}
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block font-mono text-xs text-paper/60 mb-1">Price per song</label>
            <select
              value={songPrice}
              onChange={(e) => setSongPrice(e.target.value)}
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
            <label className="block font-mono text-xs text-paper/60 mb-1">Full album price (USD)</label>
            <input
              type="number"
              min="1"
              max="100"
              step="0.01"
              value={albumPriceValue}
              placeholder="8.00"
              onChange={(e) => setAlbumPrice(e.target.value)}
              className="w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper font-mono"
            />
          </div>
        </div>
        {songs.length > 0 && Number.isFinite(albumPriceCents) && (
          <p className="font-mono text-xs text-paper/50 -mt-2">
            {songs.length >= FULL_ALBUM_TRACK_COUNT
              ? `Suggested $15-20 for a ${FULL_ALBUM_TRACK_COUNT}+ song album. `
              : `Suggested $7-10 for an album under ${FULL_ALBUM_TRACK_COUNT} songs. `}
            {savings > 0
              ? `Fans save $${(savings / 100).toFixed(2)} vs. buying all ${songs.length} songs separately ($${(separately / 100).toFixed(2)}).`
              : `Buying all ${songs.length} songs separately costs $${(separately / 100).toFixed(2)}, so price the album lower to give fans a reason to buy it.`}
          </p>
        )}

        {/* Cover */}
        <div>
          <label className="block font-mono text-xs text-paper/60 mb-1">Album cover (used for every song)</label>
          <div className="flex items-center gap-4">
            <div className="w-20 h-20 rounded bg-paper/10 flex-shrink-0 overflow-hidden border border-paper/15">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={coverPreview ?? DEFAULT_TRACK_COVER_URL} alt="" className="w-full h-full object-cover" />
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
              ) : (
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => setCoverFile(e.target.files?.[0] ?? null)}
                  className="w-full text-paper font-mono text-xs file:mr-3 file:px-3 file:py-1.5 file:rounded file:border-0 file:bg-gold file:text-ink file:font-mono file:text-xs file:font-medium file:cursor-pointer hover:file:opacity-90"
                />
              )}
            </div>
          </div>
        </div>

        {/* Shared details */}
        <div>
          <label className="block font-mono text-xs text-paper/60 mb-1">Genre (optional, applies to every song)</label>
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
              Covers need the original songwriter(s)/producer(s) credited under Contributors on each song
              before they (and the album) can be sold.
            </p>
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
          <label className="block font-mono text-xs text-paper/60 mb-1">Did AI play a part in making these songs?</label>
          <select
            value={aiDisclosure}
            onChange={(e) => setAiDisclosure(e.target.value as AiDisclosureLevel)}
            className="w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper font-mono"
          >
            {AI_DISCLOSURE_LEVELS.map((level) => (
              <option key={level.value} value={level.value} className="bg-ink text-paper">
                {level.label}
              </option>
            ))}
          </select>
        </div>

        {!RADIO_EXCLUDED_GENRES.includes(genre) && (
          <label className="flex items-start gap-2 font-mono text-xs text-paper/70 border border-gold/30 bg-gold/5 rounded-lg px-3 py-2.5">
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

        <SongwriterFields
          album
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
            className="mt-0.5"
          />
          <span>{RIGHTS_ATTESTATION_TEXT}</span>
        </label>

        <p className="font-mono text-xs text-paper/50">
          Lyrics, splits, licensing and pre-order dates can be added to each song in your Catalog afterwards.
        </p>

        <button
          type="submit"
          disabled={uploading}
          className="mt-1 bg-gold text-ink font-mono text-base font-medium rounded-lg px-6 py-3.5 hover:opacity-90 disabled:opacity-50"
        >
          {uploading ? "Releasing album..." : `Release album${songs.length ? ` (${songs.length} songs)` : ""}`}
        </button>

        {status && (
          <div className="-mt-1">
            <p className="font-mono text-xs text-paper/60 mb-1">
              {status}
              {uploading && status.endsWith("uploading") ? ` · ${percent}%` : ""}
            </p>
            {uploading && status.endsWith("uploading") && (
              <div className="h-1.5 rounded bg-paper/10 overflow-hidden">
                <div className="h-full bg-gold transition-all" style={{ width: `${percent}%` }} />
              </div>
            )}
            {uploading && <p className="font-mono text-xs text-paper/40 mt-1">Keep this page open until it finishes.</p>}
          </div>
        )}

        {skipped.length > 0 && (
          <ul className="font-mono text-xs text-rust flex flex-col gap-1">
            {skipped.map((s, i) => (
              <li key={i}>
                &ldquo;{s.title}&rdquo; wasn&apos;t added: {s.reason}
              </li>
            ))}
          </ul>
        )}
      </form>
    </CollapsibleSection>
  );
}
