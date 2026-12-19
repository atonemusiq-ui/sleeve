import { createHash } from "crypto";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { isPreorder } from "@/lib/preorder";
import { planOf, type Plan } from "@/lib/plans";
import { renderSongVideo } from "@/lib/songVideo/render";

// Finds or makes the video for a song. Server only (needs ffmpeg).
//
// Videos live in the public track-previews bucket next to the song's preview
// clip, at a path that includes a fingerprint of everything shown in them. So
// there's no database column: if the file exists it's current, and changing
// the cover, title or snippet simply leads to a new one.

const BUCKET = "track-previews";
const LAYOUT_VERSION = 1;
const MAX_INPUT_BYTES = 40 * 1024 * 1024;

export type SongForVideo = {
  id: string;
  title: string;
  coverUrl: string | null;
  previewUrl: string;
  artistId: string;
  artistUserId: string;
  artistName: string;
  albumTitle: string | null;
  isPreorder: boolean;
  plan: Plan;
};

export async function loadSongForVideo(trackId: string): Promise<SongForVideo | null> {
  const admin = createServiceRoleClient();
  const { data } = await admin
    .from("tracks")
    .select("id, title, cover_url, preview_url, release_at, frozen, artist_id, artists ( user_id, plan, profiles ( display_name ) )")
    .eq("id", trackId)
    .maybeSingle();
  if (!data || data.frozen || !data.preview_url) return null;
  const { data: albums } = await admin
    .from("album_tracks")
    .select("albums ( title, created_at )")
    .eq("track_id", trackId);
  const one = (v: any) => (Array.isArray(v) ? v[0] : v);
  const album = (albums ?? [])
    .map((r: any) => one(r.albums))
    .filter(Boolean)
    .sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  const artist = one(data.artists);
  if (!artist) return null;
  return {
    id: data.id,
    title: String(data.title).trim(),
    coverUrl: data.cover_url,
    previewUrl: data.preview_url,
    artistId: data.artist_id,
    artistUserId: artist.user_id,
    artistName: one(artist.profiles)?.display_name?.trim() || "New artist",
    albumTitle: album?.title?.trim() || null,
    isPreorder: isPreorder(data.release_at),
    plan: planOf(artist.plan),
  };
}

function folderFor(song: SongForVideo) {
  return `${song.artistId}/song-videos`;
}

function fileFor(song: SongForVideo) {
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([LAYOUT_VERSION, song.title, song.artistName, song.albumTitle, song.coverUrl, song.previewUrl, song.isPreorder])
    )
    .digest("hex")
    .slice(0, 12);
  return `${song.id}-${fingerprint}.mp4`;
}

export function songVideoUrl(song: SongForVideo): string {
  return createServiceRoleClient().storage.from(BUCKET).getPublicUrl(`${folderFor(song)}/${fileFor(song)}`).data.publicUrl;
}

async function filesFor(song: SongForVideo): Promise<string[]> {
  const { data, error } = await createServiceRoleClient()
    .storage.from(BUCKET)
    .list(folderFor(song), { search: song.id, limit: 20 });
  if (error) throw new Error(`Listing song videos failed: ${error.message}`);
  return (data ?? []).map((f) => f.name);
}

export async function songVideoExists(song: SongForVideo): Promise<boolean> {
  return (await filesFor(song)).includes(fileFor(song));
}

// Only files from Fyby's own storage are ever fetched.
async function download(url: string): Promise<Buffer | null> {
  const base = `${(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "")}/storage/v1/object/public/`;
  if (!url.startsWith(base)) return null;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) return null;
  if (Number(res.headers.get("content-length") ?? 0) > MAX_INPUT_BYTES) return null;
  const data = Buffer.from(await res.arrayBuffer());
  return data.length <= MAX_INPUT_BYTES ? data : null;
}

// Returns the finished MP4, making and saving it first if needed.
export async function getSongVideo(song: SongForVideo): Promise<Buffer> {
  const bucket = createServiceRoleClient().storage.from(BUCKET);
  const path = `${folderFor(song)}/${fileFor(song)}`;
  const existing = await filesFor(song);
  if (existing.includes(fileFor(song))) {
    const { data } = await bucket.download(path);
    if (data) return Buffer.from(await data.arrayBuffer());
  }

  const [audio, cover] = await Promise.all([
    download(song.previewUrl),
    song.coverUrl ? download(song.coverUrl).catch(() => null) : null,
  ]);
  if (!audio) throw new Error("The song's preview clip couldn't be downloaded");
  const video = await renderSongVideo(song, audio, cover);
  const { error } = await bucket.upload(path, video, { contentType: "video/mp4", upsert: true, cacheControl: "31536000" });
  if (error) throw new Error(`Saving the song video failed: ${error.message}`);

  // Versions with an old cover, title or snippet.
  const stale = existing.filter((name) => name !== fileFor(song)).map((name) => `${folderFor(song)}/${name}`);
  if (stale.length) await bucket.remove(stale);
  return video;
}

export function songVideoFileName(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .slice(0, 40);
  return `${slug || "song"}-fyby.mp4`;
}
