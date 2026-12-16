"use client";

import { useId } from "react";
import {
  LICENSE_ACCEPT,
  MAX_SONGWRITERS,
  WRITING_CHOICES,
  blankWriter,
  needsLicense,
  shareTotal,
  type SongRightsInput,
  type SongWriterInput,
  type WritingChoice,
} from "@/lib/songRights";

const INPUT = "w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper text-sm";
const LABEL = "block font-mono text-xs text-paper/60 mb-1";

// "Who wrote this song?" Used by the single upload, the album upload and the
// catalog, so all three ask for the same details.
export default function SongwriterFields({
  value,
  onChange,
  licenseFile,
  onLicenseFile,
  aiGenerated = false,
  album = false,
  disabled = false,
}: {
  value: SongRightsInput;
  onChange: (next: SongRightsInput) => void;
  licenseFile: File | null;
  onLicenseFile: (file: File | null) => void;
  aiGenerated?: boolean;
  // Album upload: one answer for every song, with no per-song ID codes.
  album?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const set = (patch: Partial<SongRightsInput>) => onChange({ ...value, ...patch });
  const setWriter = (index: number, patch: Partial<SongWriterInput>) =>
    set({ writers: value.writers.map((w, i) => (i === index ? { ...w, ...patch } : w)) });

  function choose(writing: WritingChoice) {
    // Start a co-written song with the artist and one open co-writer.
    if (writing === "cowritten" && value.writers.length < 2) {
      const first = value.writers[0] ?? blankWriter(true);
      set({ writing, writers: [{ ...first, sharePercent: "50" }, blankWriter(false, "50")] });
    } else if (writing === "solo") {
      const artist = value.writers.find((w) => w.isArtist) ?? blankWriter(true);
      set({ writing, writers: [{ ...artist, sharePercent: "100" }] });
    } else {
      set({ writing });
    }
  }

  const choices: { value: WritingChoice; label: string }[] = [
    ...WRITING_CHOICES,
    ...(aiGenerated ? [{ value: "ai_only" as const, label: "No person wrote it (fully AI)" }] : []),
  ];
  const hasWriters = value.writing === "solo" || value.writing === "cowritten";
  const writers = value.writing === "solo" ? value.writers.slice(0, 1) : value.writers;
  const total = shareTotal(writers);

  return (
    <fieldset disabled={disabled} className="border border-gold/30 rounded-lg px-4 py-4 flex flex-col gap-4 min-w-0">
      <legend className="px-1 font-display text-lg text-gold">
        {album ? "Who wrote these songs?" : "Who wrote this song?"}
      </legend>
      <p className="font-mono text-xs text-paper/60 -mt-2">
        Songwriters are owed a royalty every time a song sells. This is separate from contributor splits.
        {album && " Your answer applies to every song. You can change any song later in your Catalog."}
      </p>

      <div className="flex flex-col gap-2">
        {choices.map((c) => (
          <label
            key={c.value}
            className={`flex items-center gap-2.5 rounded-lg border px-3 py-2.5 font-mono text-sm cursor-pointer ${
              value.writing === c.value ? "border-gold bg-gold/10 text-gold" : "border-paper/20 text-paper/80"
            }`}
          >
            <input
              type="radio"
              name={`${id}-writing`}
              checked={value.writing === c.value}
              onChange={() => choose(c.value)}
            />
            <span>{c.label}</span>
          </label>
        ))}
      </div>

      {hasWriters &&
        writers.map((w, i) => (
          <div key={i} className="border border-paper/15 rounded-lg px-3 py-3 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <span className="font-mono text-xs text-paper/70">{w.isArtist ? "The artist" : "Co-writer"}</span>
              {value.writing === "cowritten" && value.writers.length > 1 && (
                <button
                  type="button"
                  onClick={() => set({ writers: value.writers.filter((_, n) => n !== i) })}
                  className="font-mono text-xs text-rust hover:underline"
                >
                  Remove
                </button>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={`${id}-name-${i}`} className={LABEL}>Legal name</label>
                <input
                  id={`${id}-name-${i}`}
                  value={w.legalName}
                  maxLength={200}
                  onChange={(e) => setWriter(i, { legalName: e.target.value })}
                  className={INPUT}
                />
              </div>
              {value.writing === "cowritten" && (
                <div>
                  <label htmlFor={`${id}-share-${i}`} className={LABEL}>Songwriting share (%)</label>
                  <input
                    id={`${id}-share-${i}`}
                    value={w.sharePercent}
                    inputMode="decimal"
                    onChange={(e) => setWriter(i, { sharePercent: e.target.value })}
                    className={INPUT}
                  />
                </div>
              )}
              {!w.isArtist && (
                <div className="sm:col-span-2">
                  <label htmlFor={`${id}-email-${i}`} className={LABEL}>Email</label>
                  <input
                    id={`${id}-email-${i}`}
                    type="email"
                    value={w.email}
                    onChange={(e) => setWriter(i, { email: e.target.value })}
                    className={INPUT}
                  />
                </div>
              )}
            </div>
            <details className="font-mono text-xs text-paper/60">
              <summary className="cursor-pointer text-gold">Publishing details (optional)</summary>
              <div className="grid gap-3 sm:grid-cols-3 mt-3">
                <div>
                  <label htmlFor={`${id}-pro-${i}`} className={LABEL}>PRO (ASCAP, BMI...)</label>
                  <input
                    id={`${id}-pro-${i}`}
                    value={w.pro}
                    maxLength={60}
                    onChange={(e) => setWriter(i, { pro: e.target.value })}
                    className={INPUT}
                  />
                </div>
                <div>
                  <label htmlFor={`${id}-ipi-${i}`} className={LABEL}>IPI number</label>
                  <input
                    id={`${id}-ipi-${i}`}
                    value={w.ipi}
                    inputMode="numeric"
                    onChange={(e) => setWriter(i, { ipi: e.target.value })}
                    className={INPUT}
                  />
                </div>
                <div>
                  <label htmlFor={`${id}-pub-${i}`} className={LABEL}>Publisher</label>
                  <input
                    id={`${id}-pub-${i}`}
                    value={w.publisher}
                    maxLength={200}
                    onChange={(e) => setWriter(i, { publisher: e.target.value })}
                    className={INPUT}
                  />
                </div>
              </div>
            </details>
          </div>
        ))}

      {value.writing === "cowritten" && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {value.writers.length < MAX_SONGWRITERS && (
              <button
                type="button"
                onClick={() => set({ writers: [...value.writers, blankWriter()] })}
                className="font-mono text-xs px-3 py-1.5 rounded border border-gold/40 text-gold hover:bg-gold/10"
              >
                + Add a co-writer
              </button>
            )}
            {!value.writers.some((w) => w.isArtist) && value.writers.length < MAX_SONGWRITERS && (
              <button
                type="button"
                onClick={() => set({ writers: [blankWriter(true), ...value.writers] })}
                className="font-mono text-xs px-3 py-1.5 rounded border border-paper/20 hover:bg-paper/10"
              >
                + Add the artist
              </button>
            )}
          </div>
          <p aria-live="polite" className={`font-mono text-xs ${total === 100 ? "text-forest" : "text-rust"}`}>
            Total: {total}% {total === 100 ? "✓" : "(must be 100%)"}
          </p>
        </div>
      )}

      {(value.writing === "cover" || value.writing === "public_domain") && (
        <p className="font-mono text-xs text-paper/60">
          {value.writing === "cover"
            ? "Add the license below if you have it. The original songwriters also need to be credited under Contributors before a cover can sell."
            : "Public domain means the song's copyright has ended. Fyby will check this one."}
        </p>
      )}

      {value.writing && (
        <label className="flex items-start gap-2 font-mono text-xs text-paper/70">
          <input
            type="checkbox"
            checked={value.hasSamples}
            onChange={(e) => set({ hasSamples: e.target.checked })}
            className="mt-0.5"
          />
          <span>{album ? "These songs use" : "This song uses"} a sample of someone else&apos;s recording.</span>
        </label>
      )}

      {needsLicense(value) && (
        <div>
          <label htmlFor={`${id}-license`} className={LABEL}>License (PDF, PNG or JPG)</label>
          {licenseFile || value.licensePath ? (
            <div className="flex items-center justify-between gap-3 font-mono text-xs text-paper/70">
              <span className="truncate">{licenseFile ? licenseFile.name : "License on file ✓"}</span>
              <button
                type="button"
                onClick={() => {
                  onLicenseFile(null);
                  set({ licensePath: null });
                }}
                className="text-rust hover:underline flex-shrink-0"
              >
                Replace
              </button>
            </div>
          ) : (
            <input
              id={`${id}-license`}
              type="file"
              accept={LICENSE_ACCEPT}
              onChange={(e) => onLicenseFile(e.target.files?.[0] ?? null)}
              className="w-full text-paper font-mono text-xs file:mr-3 file:px-3 file:py-1.5 file:rounded file:border-0 file:bg-gold file:text-ink file:font-mono file:text-xs file:font-medium file:cursor-pointer hover:file:opacity-90"
            />
          )}
        </div>
      )}

      {value.writing && !album && (
        <details className="font-mono text-xs text-paper/60">
          <summary className="cursor-pointer text-gold">Song ID codes (optional)</summary>
          <div className="grid gap-3 sm:grid-cols-2 mt-3">
            <div>
              <label htmlFor={`${id}-isrc`} className={LABEL}>ISRC (this recording)</label>
              <input id={`${id}-isrc`} value={value.isrc} onChange={(e) => set({ isrc: e.target.value })} className={INPUT} />
            </div>
            <div>
              <label htmlFor={`${id}-iswc`} className={LABEL}>ISWC (the written song)</label>
              <input id={`${id}-iswc`} value={value.iswc} onChange={(e) => set({ iswc: e.target.value })} className={INPUT} />
            </div>
          </div>
          <p className="mt-2">
            Your distributor may have given you an ISRC. Your PRO gives you the ISWC when you register the song.
          </p>
        </details>
      )}
    </fieldset>
  );
}
