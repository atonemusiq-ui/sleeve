import { requireAdminPage } from "@/lib/admin";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { HOOK_PREVIEW_SUFFIX } from "@/lib/findHook";
import SnippetUpdater from "./SnippetUpdater";

export const dynamic = "force-dynamic";

// Re-makes the preview for songs uploaded before previews were 30 seconds
// starting just before the hook. The work happens in the admin's browser
// (SnippetUpdater.tsx), one song at a time.
export default async function AdminSnippetsPage() {
  await requireAdminPage();
  const db = createServiceRoleClient();
  const { data } = await db
    .from("tracks")
    .select("id, title, preview_url, audio_path, audio_url, created_at, artists ( profiles ( display_name ) )")
    .order("created_at", { ascending: true });

  const songs = (data ?? [])
    .filter((t: any) => t.audio_path || t.audio_url)
    .map((t: any) => {
      const artist = Array.isArray(t.artists) ? t.artists[0] : t.artists;
      const profile = Array.isArray(artist?.profiles) ? artist.profiles[0] : artist?.profiles;
      return {
        id: t.id as string,
        title: t.title as string,
        artistName: (profile?.display_name as string)?.trim() || "Unknown artist",
        done: Boolean(t.preview_url && String(t.preview_url).endsWith(HOOK_PREVIEW_SUFFIX)),
      };
    });

  return (
    <main className="max-w-3xl mx-auto px-6 py-10">
      <h1 className="font-display text-3xl mb-2">Song snippets</h1>
      <p className="text-paper/60 text-sm mb-8">
        Every preview is now 30 seconds and starts 4 seconds before the hook. Songs uploaded before
        that still play a 15-second clip from the top. Tap the button to redo them all. Keep this page
        open until it finishes; each song takes a few seconds.
      </p>
      <SnippetUpdater songs={songs} />
    </main>
  );
}
