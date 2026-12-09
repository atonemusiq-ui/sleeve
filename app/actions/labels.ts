"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { FOUNDER_EMAILS } from "@/lib/admin";
import { isLabelMember, managingLink } from "@/lib/labels";

// Fyby Label Accounts (supabase/labels.sql, app/dashboard/label/page.tsx).

export type LabelActionResult = { error?: string; artistId?: string };

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

async function currentUser() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user;
}

async function isLabelOwner(userId: string, labelId: string): Promise<boolean> {
  const admin = createServiceRoleClient();
  const { data } = await admin
    .from("label_members")
    .select("role")
    .eq("label_id", labelId)
    .eq("user_id", userId)
    .maybeSingle();
  return data?.role === "owner";
}

function refresh(artistId?: string) {
  revalidatePath("/dashboard/label");
  revalidatePath("/dashboard/catalog");
  revalidatePath("/");
  if (artistId) revalidatePath(`/artists/${artistId}`);
}

// Moves a song onto one of the user's labels, or off any label (labelId
// null). A song is on one label at a time; the user can switch it between
// their labels whenever the artist is on both rosters.
export async function setTrackLabel(trackId: string, labelId: string | null): Promise<LabelActionResult> {
  const user = await currentUser();
  if (!user) return { error: "You must be logged in." };
  const admin = createServiceRoleClient();

  const { data: track } = await admin
    .from("tracks")
    .select("id, artist_id, artists ( user_id )")
    .eq("id", trackId)
    .maybeSingle();
  if (!track) return { error: "Song not found." };
  const ownerId = (Array.isArray((track as any).artists) ? (track as any).artists[0] : (track as any).artists)?.user_id;
  const owns = ownerId === user.id;

  if (labelId) {
    const link = await managingLink(user.id, track.artist_id, labelId);
    if (!link && !(owns && (await isLabelMember(user.id, labelId)))) {
      return { error: "This artist isn't on that label's roster." };
    }
  } else if (!owns && !(await managingLink(user.id, track.artist_id))) {
    return { error: "You can't change this song." };
  }

  const { error } = await admin.from("tracks").update({ label_id: labelId }).eq("id", trackId);
  if (error) return { error: `Saving failed: ${error.message}` };
  refresh(track.artist_id);
  return {};
}

// The label's default share of an artist's payout, applied to songs the
// label uploads from now on (existing songs keep their contributor splits).
export async function setLabelShare(labelId: string, artistId: string, percent: number): Promise<LabelActionResult> {
  const user = await currentUser();
  if (!user) return { error: "You must be logged in." };
  if (!(await isLabelOwner(user.id, labelId))) return { error: "Only the label owner can change splits." };
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    return { error: "The label share has to be between 0 and 100%." };
  }
  const admin = createServiceRoleClient();
  const { error } = await admin
    .from("label_artists")
    .update({ label_share_percent: Math.round(percent * 10) / 10 })
    .eq("label_id", labelId)
    .eq("artist_id", artistId);
  if (error) return { error: `Saving failed: ${error.message}` };
  refresh();
  return {};
}

// Creates a label-owned AI artist: a real Fyby artist page with no person
// behind its login (a random, never-shared password on a no-reply address),
// flagged artists.is_ai so every song must be marked as AI-made. The label
// takes 100% of its payouts by default.
export async function createAiArtist(labelId: string, rawName: string): Promise<LabelActionResult> {
  const user = await currentUser();
  if (!user) return { error: "You must be logged in." };
  if (!(await isLabelMember(user.id, labelId))) return { error: "You're not on this label." };
  const name = rawName.replace(/\s+/g, " ").trim();
  if (!name) return { error: "Give the AI artist a name." };
  if (name.length > 60) return { error: "Keep the name to 60 characters or fewer." };

  const admin = createServiceRoleClient();
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: `noreply+ai-${crypto.randomUUID()}@getfyby.com`,
    password: `${crypto.randomUUID()}${crypto.randomUUID()}`,
    email_confirm: true,
    user_metadata: { role: "artist", display_name: name },
  });
  if (createError || !created?.user) return { error: `Couldn't create the artist: ${createError?.message ?? "unknown error"}` };

  // The signup trigger (handle_new_user) makes the profile and artist rows.
  const { data: artist } = await admin.from("artists").select("id").eq("user_id", created.user.id).maybeSingle();
  if (!artist) return { error: "The artist page wasn't created. Please try again." };

  await admin.from("artists").update({ is_ai: true }).eq("id", artist.id);
  const { error: linkError } = await admin
    .from("label_artists")
    .insert({ label_id: labelId, artist_id: artist.id, status: "active", label_share_percent: 100 });
  if (linkError) return { error: `Couldn't add the artist to the roster: ${linkError.message}` };

  refresh(artist.id);
  return { artistId: artist.id };
}

// Adds an existing Fyby artist to a label's roster by their page link (or
// id). For now only Fyby's founder can do this, based on the management
// agreements he already has; an invite-and-accept flow comes with opening
// labels to other companies.
export async function addArtistToLabel(labelId: string, artistRef: string): Promise<LabelActionResult> {
  const user = await currentUser();
  if (!user) return { error: "You must be logged in." };
  if (!FOUNDER_EMAILS.includes((user.email ?? "").toLowerCase())) {
    return { error: "Adding existing artists isn't open yet. Contact support@getfyby.com." };
  }
  if (!(await isLabelOwner(user.id, labelId))) return { error: "Only the label owner can add artists." };
  const artistId = artistRef.match(UUID_RE)?.[0];
  if (!artistId) return { error: "Paste the artist's Fyby page link (getfyby.com/artists/…)." };

  const admin = createServiceRoleClient();
  const { data: artist } = await admin.from("artists").select("id").eq("id", artistId).maybeSingle();
  if (!artist) return { error: "No Fyby artist has that link." };

  const { error } = await admin
    .from("label_artists")
    .upsert({ label_id: labelId, artist_id: artistId, status: "active" }, { onConflict: "label_id,artist_id" });
  if (error) return { error: `Couldn't add the artist: ${error.message}` };
  refresh(artistId);
  return { artistId };
}

export async function removeArtistFromLabel(labelId: string, artistId: string): Promise<LabelActionResult> {
  const user = await currentUser();
  if (!user) return { error: "You must be logged in." };
  if (!(await isLabelOwner(user.id, labelId))) return { error: "Only the label owner can remove artists." };
  const admin = createServiceRoleClient();
  const { error } = await admin
    .from("label_artists")
    .update({ status: "removed" })
    .eq("label_id", labelId)
    .eq("artist_id", artistId);
  if (error) return { error: `Couldn't remove the artist: ${error.message}` };
  refresh(artistId);
  return {};
}
