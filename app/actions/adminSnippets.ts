"use server";

import { revalidatePath } from "next/cache";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { requireAdminAction, logAdminAction } from "@/lib/admin";
import { HOOK_PREVIEW_SUFFIX } from "@/lib/findHook";

// Back office "Update all snippets" (app/admin/snippets). The admin's
// browser does the audio work (find the hook, cut 30 seconds) one song at a
// time; these two actions hand it the song and save the result.

function publicPathIn(bucket: string, url: string | null | undefined): string | null {
  if (!url) return null;
  const marker = `/object/public/${bucket}/`;
  const at = url.indexOf(marker);
  return at === -1 ? null : decodeURIComponent(url.slice(at + marker.length));
}

export type SnippetJob = { audioUrl: string; uploadPath: string; uploadToken: string } | { error: string };

// A short-lived link to the full song, and a one-time upload slot for its new preview.
export async function startSnippetJob(trackId: string): Promise<SnippetJob> {
  await requireAdminAction();
  const db = createServiceRoleClient();
  const { data: track } = await db
    .from("tracks")
    .select("id, artist_id, audio_path, audio_url")
    .eq("id", trackId)
    .maybeSingle();
  if (!track) return { error: "Song not found." };

  let audioUrl: string | null = null;
  if (track.audio_path) {
    const { data } = await db.storage.from("track-audio").createSignedUrl(track.audio_path, 60 * 30);
    audioUrl = data?.signedUrl ?? null;
  } else {
    audioUrl = (track as any).audio_url ?? null;
  }
  if (!audioUrl) return { error: "No song file." };

  const uploadPath = `${track.artist_id}/${Date.now()}${HOOK_PREVIEW_SUFFIX}`;
  const { data: slot, error } = await db.storage.from("track-previews").createSignedUploadUrl(uploadPath);
  if (error || !slot) return { error: `Couldn't prepare the upload: ${error?.message ?? "unknown"}` };

  return { audioUrl, uploadPath, uploadToken: slot.token };
}

// Points the song at its new preview and deletes the old clip.
export async function finishSnippetJob(trackId: string, uploadPath: string): Promise<{ error?: string }> {
  const me = await requireAdminAction();
  const db = createServiceRoleClient();
  const { data: track } = await db.from("tracks").select("id, artist_id, preview_url").eq("id", trackId).maybeSingle();
  if (!track) return { error: "Song not found." };
  if (!uploadPath.startsWith(`${track.artist_id}/`) || !uploadPath.endsWith(HOOK_PREVIEW_SUFFIX) || uploadPath.includes("..")) {
    return { error: "Unexpected preview path." };
  }

  const previewUrl = db.storage.from("track-previews").getPublicUrl(uploadPath).data.publicUrl;
  const { error } = await db.from("tracks").update({ preview_url: previewUrl }).eq("id", trackId);
  if (error) return { error: `Saving failed: ${error.message}` };

  const oldPath = publicPathIn("track-previews", track.preview_url);
  if (oldPath && oldPath !== uploadPath) await db.storage.from("track-previews").remove([oldPath]);

  await logAdminAction(me.email, "Updated song snippet (30 sec, hook)", trackId);
  revalidatePath(`/artists/${track.artist_id}`);
  revalidatePath(`/s/${trackId}`);
  return {};
}

export async function finishSnippetBatch() {
  await requireAdminAction();
  revalidatePath("/");
  revalidatePath("/discover");
  revalidatePath("/artists");
  revalidatePath("/admin/snippets");
}
