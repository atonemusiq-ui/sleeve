import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { GENRES } from "@/lib/genres";
import { FOUNDER_EMAILS } from "@/lib/admin";
import { labelsForUser } from "@/lib/labels";
import UploadForm from "../UploadForm";
import {
  TrackLabelSelect,
  LabelShareInput,
  RemoveArtistButton,
  AddAiArtistForm,
  AddArtistForm,
} from "./LabelControls";

// Fyby Label Accounts, Phase 1 (supabase/labels.sql). A label member picks
// one of their labels, sees its roster, uploads songs straight to any
// roster artist's page (released under a label of their choice), moves
// songs between their labels, sets the label's default share, and creates
// AI artists.

export const dynamic = "force-dynamic";

type RosterArtist = {
  id: string;
  name: string;
  isAi: boolean;
  hasStripe: boolean;
  sharePercent: number;
};

type Song = {
  id: string;
  title: string;
  artist_id: string;
  label_id: string | null;
  price_cents: number;
  cover_url: string | null;
  frozen: boolean | null;
};

export default async function LabelPage({
  searchParams,
}: {
  searchParams?: { label?: string; artist?: string; uploaded?: string };
}) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const labels = await labelsForUser(user.id);
  if (labels.length === 0) redirect("/dashboard");

  const current = labels.find((l) => l.id === searchParams?.label) ?? labels[0];
  const isOwner = current.role === "owner";
  const isFounder = FOUNDER_EMAILS.includes((user.email ?? "").toLowerCase());
  const admin = createServiceRoleClient();

  const { data: rosterRows } = await admin
    .from("label_artists")
    .select("artist_id, label_share_percent, artists ( id, is_ai, stripe_account_id, profiles ( display_name ) )")
    .eq("label_id", current.id)
    .eq("status", "active");

  const roster: RosterArtist[] = (rosterRows ?? [])
    .map((row: any) => {
      const a = Array.isArray(row.artists) ? row.artists[0] : row.artists;
      if (!a) return null;
      const p = Array.isArray(a.profiles) ? a.profiles[0] : a.profiles;
      return {
        id: a.id as string,
        name: ((p?.display_name as string) ?? "").trim() || "Unnamed artist",
        isAi: Boolean(a.is_ai),
        hasStripe: Boolean(a.stripe_account_id),
        sharePercent: Number(row.label_share_percent) || 0,
      };
    })
    .filter((a): a is RosterArtist => Boolean(a))
    .sort((a, b) => a.name.localeCompare(b.name));

  const rosterIds = roster.map((a) => a.id);
  const { data: songRows } = rosterIds.length
    ? await admin
        .from("tracks")
        .select("id, title, artist_id, label_id, price_cents, cover_url, frozen, created_at")
        .in("artist_id", rosterIds)
        .order("created_at", { ascending: false })
    : { data: [] as any[] };
  const songs = (songRows ?? []) as Song[];
  const songCount = (artistId: string) => songs.filter((s) => s.artist_id === artistId).length;

  const selected = roster.find((a) => a.id === searchParams?.artist) ?? null;

  // Labels the selected artist can be released under: the user's labels
  // that have this artist on their active roster.
  let releaseLabels: { id: string; name: string }[] = [];
  if (selected) {
    const { data: links } = await admin
      .from("label_artists")
      .select("label_id")
      .eq("artist_id", selected.id)
      .eq("status", "active")
      .in(
        "label_id",
        labels.map((l) => l.id)
      );
    const ids = new Set((links ?? []).map((l: any) => l.label_id as string));
    releaseLabels = labels.filter((l) => ids.has(l.id)).map(({ id, name }) => ({ id, name }));
  }

  const { data: approvedGenreRows } = await supabase.from("approved_genres").select("name").order("name");
  const allGenres = [...GENRES, ...(approvedGenreRows ?? []).map((g: any) => g.name as string)];

  const labelName = (id: string | null) => labels.find((l) => l.id === id)?.name ?? null;
  const selectedSongs = selected ? songs.filter((s) => s.artist_id === selected.id) : [];
  const justUploaded = searchParams?.uploaded ? songs.find((s) => s.id === searchParams.uploaded) : null;
  const pageHref = (artistId?: string) =>
    `/dashboard/label?label=${current.id}${artistId ? `&artist=${artistId}` : ""}`;

  return (
    <main className="max-w-5xl mx-auto px-6 py-12 flex flex-col gap-10">
      <header className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.2em] text-gold">Fyby Label</p>
            <h1 className="font-display text-3xl mt-1">{current.name}</h1>
          </div>
          <Link href="/dashboard" className="font-mono text-sm hover:text-gold">
            ← Artist Studio
          </Link>
        </div>
        {labels.length > 1 && (
          <nav aria-label="Your labels" className="flex flex-wrap gap-2">
            {labels.map((l) => (
              <Link
                key={l.id}
                href={`/dashboard/label?label=${l.id}`}
                className={`font-mono text-xs px-3 py-2 rounded border ${
                  l.id === current.id ? "border-gold bg-gold text-ink" : "border-paper/20 hover:border-gold/60"
                }`}
              >
                {l.name}
              </Link>
            ))}
          </nav>
        )}
      </header>

      {justUploaded && (
        <p className="font-mono text-sm text-green-400 border border-green-500/40 bg-green-500/10 rounded px-4 py-3">
          “{justUploaded.title}” is live
          {justUploaded.label_id ? ` on ${labelName(justUploaded.label_id)}` : ""}.
        </p>
      )}

      <section aria-labelledby="roster-h" className="border border-paper/15 rounded-lg overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-paper/10">
          <h2 id="roster-h" className="font-display text-xl">
            Roster
          </h2>
          <span className="font-mono text-xs text-paper/50">
            {roster.length} artist{roster.length === 1 ? "" : "s"}
          </span>
        </div>
        {roster.length === 0 ? (
          <p className="px-5 py-6 font-mono text-sm text-paper/60">No artists on this label yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[640px]">
              <thead>
                <tr className="text-left font-mono text-xs text-paper/50">
                  <th scope="col" className="px-5 py-3 font-normal">Artist</th>
                  <th scope="col" className="px-2 py-3 font-normal">Songs</th>
                  <th scope="col" className="px-2 py-3 font-normal">Payouts</th>
                  <th scope="col" className="px-2 py-3 font-normal">Label share</th>
                  <th scope="col" className="px-5 py-3 font-normal text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {roster.map((a) => (
                  <tr
                    key={a.id}
                    className={`border-t border-paper/10 ${selected?.id === a.id ? "bg-gold/5" : ""}`}
                  >
                    <td className="px-5 py-3">
                      <Link href={`/artists/${a.id}`} className="hover:text-gold">
                        {a.name}
                      </Link>
                      {a.isAi && (
                        <span className="ml-2 font-mono text-[10px] px-2 py-0.5 rounded-full bg-violet-300 text-ink">
                          AI artist
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-3 font-mono">{songCount(a.id)}</td>
                    <td className={`px-2 py-3 font-mono text-xs ${a.hasStripe ? "text-green-400" : "text-flame"}`}>
                      {a.hasStripe ? "Connected" : a.isAi ? "Paid to label" : "Not set up"}
                    </td>
                    <td className="px-2 py-3">
                      <LabelShareInput
                        labelId={current.id}
                        artistId={a.id}
                        percent={a.sharePercent}
                        canEdit={isOwner}
                      />
                    </td>
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-3">
                        <Link
                          href={`${pageHref(a.id)}#upload`}
                          className="font-mono text-xs px-3 py-2 rounded bg-gold text-ink font-medium hover:opacity-90"
                        >
                          Upload &amp; songs
                        </Link>
                        {isOwner && <RemoveArtistButton labelId={current.id} artistId={a.id} name={a.name} />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="px-5 py-3 border-t border-paper/10 font-mono text-[11px] text-paper/50">
          Label share = the label&apos;s cut of the artist&apos;s payout. It&apos;s added automatically as a split on
          songs you upload here, from now on.
        </p>
      </section>

      {selected && (
        <section id="upload" aria-labelledby="upload-h" className="flex flex-col gap-6 scroll-mt-24">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="upload-h" className="font-display text-2xl text-gold">
              {selected.name}
            </h2>
            <Link href={pageHref()} className="font-mono text-xs text-paper/50 hover:text-gold">
              Close
            </Link>
          </div>

          <div className="border border-paper/15 rounded-lg overflow-hidden">
            <h3 className="px-5 py-3 border-b border-paper/10 font-mono text-xs text-paper/60">
              Songs on {selected.name}&apos;s page
            </h3>
            {selectedSongs.length === 0 ? (
              <p className="px-5 py-4 font-mono text-sm text-paper/60">No songs yet. Upload the first one below.</p>
            ) : (
              <ul>
                {selectedSongs.map((s) => (
                  <li
                    key={s.id}
                    className={`flex flex-wrap items-center gap-4 px-5 py-3 border-t border-paper/10 first:border-t-0 ${
                      s.id === justUploaded?.id ? "bg-green-500/10" : ""
                    }`}
                  >
                    <div className="w-10 h-10 rounded bg-paper/10 overflow-hidden flex-shrink-0">
                      {s.cover_url && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={s.cover_url} alt="" className="w-full h-full object-cover" />
                      )}
                    </div>
                    <span className="flex-1 min-w-[10rem]">
                      {s.title}
                      {s.frozen && <span className="ml-2 font-mono text-[11px] text-flame">taken down</span>}
                    </span>
                    <span className="font-mono text-sm text-forest">${(s.price_cents / 100).toFixed(2)}</span>
                    <TrackLabelSelect trackId={s.id} labelId={s.label_id} labels={releaseLabels} />
                    <Link href={`/s/${s.id}`} className="font-mono text-xs text-paper/60 hover:text-gold">
                      View
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="border border-gold/30 rounded-lg px-5 py-5 bg-gold/5">
            <h3 className="font-display text-lg mb-1">Upload a song for {selected.name}</h3>
            <p className="font-mono text-xs text-paper/60 mb-4">
              It goes live on {selected.name}&apos;s Fyby page.
              {selected.sharePercent > 0
                ? ` A ${selected.sharePercent}% label split is added automatically when you release it under ${current.name}.`
                : ""}
            </p>
            <UploadForm
              key={selected.id}
              artistId={selected.id}
              allGenres={allGenres}
              labels={releaseLabels}
              defaultLabelId={current.id}
              returnTo={pageHref(selected.id)}
              isAiArtist={selected.isAi}
            />
          </div>
        </section>
      )}

      <section aria-labelledby="add-h" className="grid gap-6 md:grid-cols-2">
        <h2 id="add-h" className="sr-only">
          Add artists
        </h2>
        <div className="border border-paper/15 rounded-lg px-5 py-5">
          <h3 className="font-display text-lg mb-3">Create an AI artist</h3>
          <p className="font-mono text-xs text-paper/60 mb-4">
            A label-owned artist page. Its songs are always marked as AI-made, and the label gets 100% of its payouts
            unless you change the share.
          </p>
          <AddAiArtistForm labelId={current.id} />
        </div>
        {isFounder && isOwner && (
          <div className="border border-paper/15 rounded-lg px-5 py-5">
            <h3 className="font-display text-lg mb-3">Add an existing Fyby artist</h3>
            <p className="font-mono text-xs text-paper/60 mb-4">
              For artists you already manage. Paste the link to their Fyby page.
            </p>
            <AddArtistForm labelId={current.id} />
          </div>
        )}
      </section>
    </main>
  );
}
