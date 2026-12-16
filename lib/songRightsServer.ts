import { createHash, randomBytes } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CleanSongRights } from "@/lib/songRights";

// Saves a song's rights with the service-role client. Callers must already
// have checked that the signed-in user owns or manages the song's artist.
//
// Pass null when there are no details yet (e.g. an upload from a page opened
// before this step existed): the song still gets a blank record.
export async function saveSongRights(
  admin: SupabaseClient,
  { trackId, userId, artistId, rights }: {
    trackId: string;
    userId: string;
    artistId: string;
    rights: CleanSongRights | null;
  }
): Promise<{ error?: string }> {
  const { error: createError } = await admin
    .from("track_rights")
    .upsert({ track_id: trackId }, { onConflict: "track_id", ignoreDuplicates: true });
  if (createError) return { error: createError.message };
  if (!rights) return {};

  if (rights.licensePath && (!rights.licensePath.startsWith(`${artistId}/`) || rights.licensePath.includes(".."))) {
    return { error: "That license file isn't in this artist's folder." };
  }

  const { data: current, error: readError } = await admin
    .from("track_rights")
    .select("song_type, has_samples, license_path, license_status, split_version")
    .eq("track_id", trackId)
    .single();
  if (readError || !current) return { error: readError?.message ?? "Rights record not found." };

  const licensed = rights.songType === "cover" || rights.hasSamples;
  const licensePath = licensed ? rights.licensePath ?? current.license_path : null;
  // An approval covers the license an admin actually looked at, so a new
  // file or a different answer sends the song back for review.
  const stillApproved =
    current.license_status === "approved" &&
    current.license_path === licensePath &&
    current.song_type === rights.songType &&
    current.has_samples === rights.hasSamples;

  const update: Record<string, unknown> = {
    song_type: rights.songType,
    has_samples: rights.hasSamples,
    isrc: rights.isrc,
    iswc: rights.iswc,
    license_path: licensePath,
    license_status: !licensed ? "not_needed" : stillApproved ? "approved" : "needed",
    updated_at: new Date().toISOString(),
  };
  if (rights.writers.length === 0) {
    // Covers and public domain songs wait for a person to check them; a song
    // with no human writer stays open. Moving to a new, empty split version
    // retires any writers saved earlier without erasing that history.
    update.status = rights.songType === "original" ? "draft" : "needs_review";
    update.attested_by = userId;
    update.attested_at = new Date().toISOString();
    if (current.split_version > 0) update.split_version = current.split_version + 1;
  }
  const { error: updateError } = await admin.from("track_rights").update(update).eq("track_id", trackId);
  if (updateError) return { error: updateError.message };
  if (rights.writers.length === 0) return {};

  // Each co-writer gets an approval record. The random token is stored only
  // as a hash; the approval email will issue a fresh one when it goes out.
  const { error: writersError } = await admin.rpc("save_track_writers", {
    p_track: trackId,
    p_user: userId,
    p_writers: rights.writers.map((w) =>
      w.is_artist ? w : { ...w, token_hash: createHash("sha256").update(randomBytes(32)).digest("hex") }
    ),
  });
  return writersError ? { error: writersError.message } : {};
}
