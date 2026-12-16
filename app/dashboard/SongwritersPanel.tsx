"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { updateSongRights } from "@/app/actions/songRights";
import { RIGHTS_STATUS_LABELS, cleanSongRights, type SongRightsInput } from "@/lib/songRights";
import { licenseFileError, uploadLicense } from "@/lib/uploadLicense";
import SongwriterFields from "./SongwriterFields";

// Songwriters on one released song, in the catalog (TrackList.tsx).
export default function SongwritersPanel({
  trackId,
  artistId,
  status,
  initial,
  aiGenerated,
}: {
  trackId: string;
  artistId: string;
  status: string;
  initial: SongRightsInput;
  aiGenerated: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [rights, setRights] = useState(initial);
  const [licenseFile, setLicenseFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setError(null);
    setSaved(false);
    const checked = cleanSongRights(rights, { aiGenerated });
    const problem = "error" in checked ? checked.error : licenseFileError(licenseFile);
    if (problem) return setError(problem);

    setBusy(true);
    try {
      const licensePath = licenseFile ? await uploadLicense(createClient(), artistId, licenseFile) : rights.licensePath;
      const result = await updateSongRights(trackId, { ...rights, licensePath });
      if (result.error) return setError(result.error);
      setRights({ ...rights, licensePath });
      setLicenseFile(null);
      setSaved(true);
      router.refresh();
    } catch (err: any) {
      setError(err?.message ?? "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  const done = status === "cleared";
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="font-mono text-xs px-2 py-1 rounded border border-gold/40 text-gold hover:bg-gold/10"
        >
          {open ? "Close songwriters" : "Songwriters"}
        </button>
        <span className={`font-mono text-xs ${done ? "text-forest" : "text-paper/60"}`}>
          {RIGHTS_STATUS_LABELS[status] ?? RIGHTS_STATUS_LABELS.draft}
        </span>
      </div>
      {open && (
        <div className="mt-3 flex flex-col gap-3">
          <SongwriterFields
            value={rights}
            onChange={(next) => {
              setRights(next);
              setSaved(false);
            }}
            licenseFile={licenseFile}
            onLicenseFile={setLicenseFile}
            aiGenerated={aiGenerated}
            disabled={busy}
          />
          {error && <p role="alert" className="text-rust font-mono text-sm">{error}</p>}
          {saved && <p role="status" className="text-forest font-mono text-xs">Songwriters saved ✓</p>}
          <button
            type="button"
            onClick={save}
            disabled={busy}
            className="self-start bg-gold text-ink font-mono text-sm font-medium rounded px-4 py-2 hover:opacity-90 disabled:opacity-50"
          >
            {busy ? "Saving..." : "Save songwriters"}
          </button>
        </div>
      )}
    </div>
  );
}
