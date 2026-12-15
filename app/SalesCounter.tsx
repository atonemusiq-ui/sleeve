import { createClient } from "@/lib/supabase/server";

// Homepage live counters: "songs sold on Fyby" plus, just under it, a smaller
// "songs uploaded by N artists" badge. The numbers come from the
// songs_sold_count() and songs_uploaded_stats() database functions
// (supabase/schema.sql), which only return totals, never who bought or
// uploaded what. Each badge hides itself if its lookup fails or its number is
// zero, so the homepage never shows a broken or zero badge.
export default async function SalesCounter() {
  const supabase = createClient();
  const [soldRes, uploadRes] = await Promise.all([
    supabase.rpc("songs_sold_count"),
    supabase.rpc("songs_uploaded_stats"),
  ]);

  const sold = !soldRes.error && typeof soldRes.data === "number" ? soldRes.data : 0;
  const stats = !uploadRes.error ? (uploadRes.data as { songs?: number; artists?: number } | null) : null;
  const songs = typeof stats?.songs === "number" ? stats.songs : 0;
  const artists = typeof stats?.artists === "number" ? stats.artists : 0;

  if (sold <= 0 && songs <= 0) return null;

  return (
    <section className="mb-10 flex flex-col items-center gap-2">
      {sold > 0 && (
        <div className="inline-flex items-center gap-3 rounded-full border border-gold/40 bg-gold/5 px-5 py-2.5">
          <span className="relative flex h-2.5 w-2.5" aria-hidden>
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-gold opacity-60" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-gold" />
          </span>
          <p className="font-mono text-sm text-paper/80">
            <span className="text-gold text-lg font-semibold tabular-nums">{sold.toLocaleString("en-US")}</span>{" "}
            {sold === 1 ? "song" : "songs"} sold on Fyby, straight from artists to fans
          </p>
        </div>
      )}

      {songs > 0 && (
        <div className="inline-flex items-center gap-2 rounded-full border border-paper/15 bg-paper/5 px-3 py-1">
          <span className="text-xs" aria-hidden>
            🎵
          </span>
          <p className="font-mono text-xs text-paper/70">
            <span className="text-gold font-semibold tabular-nums">{songs.toLocaleString("en-US")}</span>{" "}
            {songs === 1 ? "song" : "songs"} uploaded
            {artists > 0 && (
              <>
                {" "}by{" "}
                <span className="text-gold font-semibold tabular-nums">{artists.toLocaleString("en-US")}</span>{" "}
                {artists === 1 ? "artist" : "artists"}
              </>
            )}
          </p>
        </div>
      )}
    </section>
  );
}
