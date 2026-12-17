"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { generatePreviewClip } from "@/lib/generatePreviewClip";
import { startSnippetJob, finishSnippetJob, finishSnippetBatch } from "@/app/actions/adminSnippets";

type Song = { id: string; title: string; artistName: string; done: boolean };
type RowState = "waiting" | "working" | "done" | "failed";

export default function SnippetUpdater({ songs }: { songs: Song[] }) {
  const router = useRouter();
  const [state, setState] = useState<Record<string, RowState>>(() =>
    Object.fromEntries(songs.map((s) => [s.id, s.done ? "done" : "waiting"]))
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [redoAll, setRedoAll] = useState(false);

  const todo = songs.filter((s) => redoAll || state[s.id] !== "done");
  const doneCount = songs.filter((s) => state[s.id] === "done").length;

  async function updateOne(song: Song) {
    setState((m) => ({ ...m, [song.id]: "working" }));
    try {
      const job = await startSnippetJob(song.id);
      if ("error" in job) throw new Error(job.error);
      const res = await fetch(job.audioUrl);
      if (!res.ok) throw new Error("Couldn't download the song.");
      const clip = await generatePreviewClip(await res.blob());
      const supabase = createClient();
      const { error } = await supabase.storage
        .from("track-previews")
        .uploadToSignedUrl(job.uploadPath, job.uploadToken, clip, { contentType: "audio/wav" });
      if (error) throw new Error(error.message);
      const saved = await finishSnippetJob(song.id, job.uploadPath);
      if (saved.error) throw new Error(saved.error);
      setState((m) => ({ ...m, [song.id]: "done" }));
    } catch (err: any) {
      console.error("Snippet update failed:", song.title, err);
      setErrors((m) => ({ ...m, [song.id]: err?.message || "Failed" }));
      setState((m) => ({ ...m, [song.id]: "failed" }));
    }
  }

  async function runAll() {
    setRunning(true);
    setErrors({});
    for (const song of todo) {
      await updateOne(song);
    }
    await finishSnippetBatch().catch(() => {});
    setRunning(false);
    setRedoAll(false);
    router.refresh();
  }

  const label: Record<RowState, string> = {
    waiting: "Old 15-sec clip",
    working: "Updating…",
    done: "✓ 30 sec, hook",
    failed: "Failed",
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={runAll}
          disabled={running || todo.length === 0}
          className="font-mono text-sm px-4 py-2 rounded bg-gold text-ink font-medium hover:opacity-90 disabled:opacity-40"
        >
          {running ? "Updating snippets…" : todo.length ? `Update ${todo.length} snippet${todo.length === 1 ? "" : "s"}` : "All snippets are up to date"}
        </button>
        <span className="font-mono text-xs text-paper/60">
          {doneCount} of {songs.length} songs done
        </span>
        {!running && (
          <label className="font-mono text-xs text-paper/50 flex items-center gap-2">
            <input type="checkbox" checked={redoAll} onChange={(e) => setRedoAll(e.target.checked)} />
            Redo every song, including ones already done
          </label>
        )}
      </div>

      <ul className="flex flex-col divide-y divide-paper/10 border border-paper/15 rounded">
        {songs.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-4 px-4 py-2">
            <div className="min-w-0">
              <p className="truncate">{s.title}</p>
              <p className="font-mono text-[11px] text-paper/50 truncate">{s.artistName}</p>
              {errors[s.id] && <p className="font-mono text-[11px] text-rust">{errors[s.id]}</p>}
            </div>
            <div className="flex items-center gap-3 flex-shrink-0">
              <span
                className={`font-mono text-xs ${
                  state[s.id] === "done" ? "text-forest" : state[s.id] === "failed" ? "text-rust" : "text-paper/50"
                }`}
              >
                {label[state[s.id]]}
              </span>
              {!running && state[s.id] !== "working" && (
                <button
                  type="button"
                  onClick={() => updateOne(s)}
                  className="font-mono text-[11px] px-2 py-1 rounded border border-paper/20 text-paper/70 hover:border-gold/60"
                >
                  {state[s.id] === "done" ? "Redo" : "Update"}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
