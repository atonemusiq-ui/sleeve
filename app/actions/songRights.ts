"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { managingLink } from "@/lib/labels";
import { COVERS_GENRE } from "@/lib/genres";
import { cleanSongRights, type SongRightsInput } from "@/lib/songRights";
import { saveSongRights } from "@/lib/songRightsServer";

// Adds or changes the songwriters on a song that's already released
// (app/dashboard/SongwritersPanel.tsx in the catalog).
export async function updateSongRights(trackId: string, input: SongRightsInput): Promise<{ error?: string }> {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not logged in." };

  const admin = createServiceRoleClient();
  const { data: track } = await admin
    .from("tracks")
    .select("id, artist_id, genre, ai_disclosure, artists ( user_id )")
    .eq("id", trackId)
    .maybeSingle();
  if (!track) return { error: "Track not found." };
  const owns = (track as any).artists?.user_id === user.id;
  if (!owns && !(await managingLink(user.id, track.artist_id))) {
    return { error: "That track doesn't belong to your account." };
  }

  const checked = cleanSongRights(input, { aiGenerated: track.ai_disclosure === "ai_generated" });
  if ("error" in checked) return { error: checked.error };

  // Same rule as publishing: cover answers and the Covers genre go together.
  if ((checked.rights.songType === "cover") !== (track.genre === COVERS_GENRE)) {
    return {
      error:
        checked.rights.songType === "cover"
          ? "Change this song's genre to Covers first (tap Edit), then save."
          : "This song is in the Covers genre. Change its genre first (tap Edit), then save.",
    };
  }

  const saved = await saveSongRights(admin, {
    trackId,
    userId: user.id,
    artistId: track.artist_id,
    rights: checked.rights,
  });
  if (saved.error) {
    console.error("Saving song rights failed:", saved.error);
    return { error: "Saving the songwriters failed. Please try again." };
  }
  revalidatePath("/dashboard/catalog");
  return {};
}
