"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  setTrackLabel,
  setLabelShare,
  createAiArtist,
  addArtistToLabel,
  removeArtistFromLabel,
} from "@/app/actions/labels";

// Small client pieces for the Label page (app/dashboard/label/page.tsx).

const field =
  "bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper font-mono text-sm min-h-[40px]";
const goldBtn =
  "font-mono text-xs px-3 py-2 rounded bg-gold text-ink font-medium hover:opacity-90 disabled:opacity-50 min-h-[40px]";

export function TrackLabelSelect({
  trackId,
  labelId,
  labels,
}: {
  trackId: string;
  labelId: string | null;
  labels: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [value, setValue] = useState(labelId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(next: string) {
    const prev = value;
    setValue(next);
    setBusy(true);
    setError(null);
    const result = await setTrackLabel(trackId, next || null);
    setBusy(false);
    if (result.error) {
      setValue(prev);
      setError(result.error);
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-1">
      <select
        aria-label="Label for this song"
        value={value}
        disabled={busy}
        onChange={(e) => change(e.target.value)}
        className={field}
      >
        <option value="" className="bg-ink">
          No label
        </option>
        {labels.map((l) => (
          <option key={l.id} value={l.id} className="bg-ink">
            {l.name}
          </option>
        ))}
      </select>
      {error && <p className="font-mono text-[11px] text-flame">{error}</p>}
    </div>
  );
}

export function LabelShareInput({
  labelId,
  artistId,
  percent,
  canEdit,
}: {
  labelId: string;
  artistId: string;
  percent: number;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [value, setValue] = useState(String(percent));
  const [saved, setSaved] = useState(String(percent));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!canEdit) return <span className="font-mono text-sm">{percent}%</span>;

  async function save() {
    if (value === saved) return;
    setBusy(true);
    setError(null);
    const result = await setLabelShare(labelId, artistId, Number(value));
    setBusy(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setSaved(value);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-1 font-mono text-sm">
        <input
          type="number"
          min={0}
          max={100}
          step={0.5}
          value={value}
          disabled={busy}
          onChange={(e) => setValue(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
          }}
          aria-label="Label share percent"
          className={`${field} w-20`}
        />
        %
      </label>
      {error && <p className="font-mono text-[11px] text-flame">{error}</p>}
    </div>
  );
}

export function RemoveArtistButton({ labelId, artistId, name }: { labelId: string; artistId: string; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function remove() {
    if (!window.confirm(`Take ${name} off this label's roster? Their page and songs stay as they are.`)) return;
    setBusy(true);
    const result = await removeArtistFromLabel(labelId, artistId);
    setBusy(false);
    if (result.error) {
      window.alert(result.error);
      return;
    }
    router.refresh();
  }
  return (
    <button type="button" onClick={remove} disabled={busy} className="font-mono text-xs text-paper/50 hover:text-flame min-h-[40px]">
      Remove
    </button>
  );
}

export function AddAiArtistForm({ labelId }: { labelId: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!confirmed) {
      setError("Please confirm the label owns the rights first.");
      return;
    }
    setBusy(true);
    setError(null);
    const result = await createAiArtist(labelId, name);
    setBusy(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setName("");
    setConfirmed(false);
    router.push(`/dashboard/label?label=${labelId}&artist=${result.artistId}`);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 font-mono text-xs text-paper/60">
        AI artist name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required className={field} />
      </label>
      <label className="flex items-start gap-2 font-mono text-xs text-paper/70">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
        <span>
          The label owns or licensed the music, voice and likeness this artist uses, it doesn&apos;t imitate a real
          artist, and every song will be marked as made with AI.
        </span>
      </label>
      {error && <p className="font-mono text-xs text-flame">{error}</p>}
      <button type="submit" disabled={busy} className={`${goldBtn} self-start`}>
        {busy ? "Creating…" : "Create AI artist"}
      </button>
    </form>
  );
}

export function AddArtistForm({ labelId }: { labelId: string }) {
  const router = useRouter();
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const result = await addArtistToLabel(labelId, ref);
    setBusy(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setRef("");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 font-mono text-xs text-paper/60">
        Artist&apos;s Fyby page link
        <input
          value={ref}
          onChange={(e) => setRef(e.target.value)}
          placeholder="getfyby.com/artists/…"
          required
          className={field}
        />
      </label>
      {error && <p className="font-mono text-xs text-flame">{error}</p>}
      <button type="submit" disabled={busy} className={`${goldBtn} self-start`}>
        {busy ? "Adding…" : "Add to roster"}
      </button>
    </form>
  );
}
