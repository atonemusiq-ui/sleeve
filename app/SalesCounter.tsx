import { createClient } from "@/lib/supabase/server";

// Homepage "songs sold on Fyby" counter. The number comes from the
// songs_sold_count() database function (supabase/schema.sql), which only
// returns a total, never who bought what. Hidden if the lookup fails or
// nothing has sold yet, so the homepage never shows a broken or zero badge.
export default async function SalesCounter() {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("songs_sold_count");
  const sold = typeof data === "number" ? data : 0;
  if (error || sold <= 0) return null;

  return (
    <section className="mb-10 flex justify-center">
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
    </section>
  );
}
