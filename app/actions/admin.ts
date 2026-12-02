"use server";

import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { createNotification } from "@/lib/notifications";
import { revalidatePath } from "next/cache";
import { getAdmin, logAdminAction } from "@/lib/admin";

// Same allowlist as app/admin/flagged/page.tsx — kept in one place would be
// nicer, but co-locating the check with each server action means an action
// can never run for a non-admin even if the page-level gate were ever
// bypassed or a new admin route forgot to check. See that file for why this
// is email-based rather than a `role` column.

async function requireAdmin() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const me = await getAdmin();
  if (!me) {
    throw new Error("Not authorized.");
  }
  return me;
}

export async function dismissFlag(formData: FormData) {
  const me = await requireAdmin();
  const id = formData.get("id") as string;
  const admin = createServiceRoleClient();
  await admin.from("flagged_uploads").update({ status: "dismissed" }).eq("id", id);
  await logAdminAction(me.email, "Dismissed flagged upload", id);
  revalidatePath("/admin");
  revalidatePath("/admin/flagged");
}

export async function confirmDuplicateFlag(formData: FormData) {
  const me = await requireAdmin();
  const id = formData.get("id") as string;
  const admin = createServiceRoleClient();
  await admin.from("flagged_uploads").update({ status: "confirmed_duplicate" }).eq("id", id);
  await logAdminAction(me.email, "Confirmed duplicate upload", id);
  revalidatePath("/admin");
  revalidatePath("/admin/flagged");
}

// Same shape as the two above, for reported bio videos (see
// app/actions/video.ts's reportVideo and app/admin/videos/page.tsx).
export async function dismissVideoReport(formData: FormData) {
  const me = await requireAdmin();
  const id = formData.get("id") as string;
  const admin = createServiceRoleClient();
  await admin.from("reported_videos").update({ status: "dismissed" }).eq("id", id);
  await logAdminAction(me.email, "Dismissed video report", id);
  revalidatePath("/admin");
  revalidatePath("/admin/videos");
}

// Clears the artist's video (not their video_tier — they already paid for
// the feature, so a policy violation costs them the video, not the money)
// and marks the report resolved.
export async function removeReportedVideo(formData: FormData) {
  const me = await requireAdmin();
  const id = formData.get("id") as string;
  const artistId = formData.get("artistId") as string;
  const admin = createServiceRoleClient();

  await admin.from("artists").update({ bio_video_url: null, bio_video_type: null }).eq("id", artistId);
  await admin.from("reported_videos").update({ status: "removed" }).eq("id", id);

  await logAdminAction(me.email, "Removed reported video", id);
  revalidatePath("/admin");
  revalidatePath("/admin/videos");
  revalidatePath(`/artists/${artistId}`);
}

// Genre suggestions (see app/actions/genres.ts's suggestGenre and
// app/admin/genres/page.tsx) — approving one copies its name into
// approved_genres (upsert, so re-approving an already-live name is a no-op)
// so the upload form's dropdown and the storefront's rows pick it up
// immediately; the suggestion row itself just moves out of the pending
// queue rather than being deleted, so there's a record of who asked for it.
export async function approveGenreSuggestion(formData: FormData) {
  const me = await requireAdmin();
  const id = formData.get("id") as string;
  const name = (formData.get("name") as string)?.trim();
  const admin = createServiceRoleClient();

  if (name) {
    await admin.from("approved_genres").upsert({ name }, { onConflict: "name" });
  }
  await admin.from("genre_suggestions").update({ status: "approved" }).eq("id", id);

  await logAdminAction(me.email, "Approved genre", name ?? id);
  revalidatePath("/admin");
  revalidatePath("/admin/genres");
  revalidatePath("/dashboard");
  revalidatePath("/");
}

export async function rejectGenreSuggestion(formData: FormData) {
  const me = await requireAdmin();
  const id = formData.get("id") as string;
  const admin = createServiceRoleClient();

  await admin.from("genre_suggestions").update({ status: "rejected" }).eq("id", id);
  await logAdminAction(me.email, "Rejected genre suggestion", id);
  revalidatePath("/admin");
  revalidatePath("/admin/genres");
}

// "Verified Human+AI" review queue (see app/actions/verification.ts's
// startVerificationCheckout, which is what moves a track to 'pending' after
// the review fee is paid, and app/admin/verifications/page.tsx). Approving
// or rejecting doesn't touch payment — the fee already covers the review
// itself, not a guaranteed outcome (see that file's comment).
export async function approveTrackVerification(formData: FormData) {
  const me = await requireAdmin();
  const id = formData.get("id") as string;
  const admin = createServiceRoleClient();

  await admin
    .from("tracks")
    .update({ verification_status: "approved", verification_decided_at: new Date().toISOString() })
    .eq("id", id);

  await logAdminAction(me.email, "Approved Verified Human+AI badge", id);
  revalidatePath("/admin");
  revalidatePath("/admin/verifications");
  revalidatePath("/");
  revalidatePath("/ai-music");
  revalidatePath("/dashboard/catalog");
}

export async function rejectTrackVerification(formData: FormData) {
  const me = await requireAdmin();
  const id = formData.get("id") as string;
  const admin = createServiceRoleClient();

  await admin
    .from("tracks")
    .update({ verification_status: "rejected", verification_decided_at: new Date().toISOString() })
    .eq("id", id);

  await logAdminAction(me.email, "Rejected Verified Human+AI badge", id);
  revalidatePath("/admin");
  revalidatePath("/admin/verifications");
  revalidatePath("/dashboard/catalog");
}

// Content moderation (app/admin/moderation/page.tsx) — pulling a track down
// for a policy violation. Freezing, not deleting: the row, its sales
// history, and everything else about it stays exactly as it is, it just
// stops showing up anywhere public and stops being buyable (see the
// `frozen` filters added to app/page.tsx, app/ai-music/page.tsx,
// app/artists/[id]/page.tsx, app/embed/[trackId]/page.tsx,
// lib/checkoutSession.ts, and app/actions/checkout.ts's startAlbumCheckout).
// A reason is required — it's shown back to the artist both in their
// catalog (app/dashboard/TrackList.tsx) and in the notification this sends.
export async function freezeTrack(formData: FormData) {
  const me = await requireAdmin();
  const id = formData.get("id") as string;
  const reason = (formData.get("reason") as string)?.trim();

  if (!reason) {
    throw new Error("A reason is required so the artist knows what to fix.");
  }

  const admin = createServiceRoleClient();

  const { data: track } = await admin
    .from("tracks")
    .select("id, title, artist_id, artists ( user_id )")
    .eq("id", id)
    .maybeSingle();

  if (!track) {
    throw new Error("Track not found.");
  }

  await admin
    .from("tracks")
    .update({ frozen: true, frozen_reason: reason, frozen_at: new Date().toISOString() })
    .eq("id", id);

  const artistUserId = (track as any).artists?.user_id;
  if (artistUserId) {
    await createNotification(admin, {
      userId: artistUserId,
      type: "track_frozen",
      title: `Your track "${track.title}" was removed from Fyby`,
      body: reason,
      link: "/dashboard/catalog",
    });
  }

  await logAdminAction(me.email, "Flagged & froze song", `"${track.title}" — ${reason}`);
  revalidatePath("/admin");
  revalidatePath("/admin/moderation");
  revalidatePath("/dashboard/catalog");
  revalidatePath("/");
  revalidatePath("/ai-music");
  revalidatePath(`/artists/${track.artist_id}`);
}

export async function unfreezeTrack(formData: FormData) {
  const me = await requireAdmin();
  const id = formData.get("id") as string;
  const admin = createServiceRoleClient();

  const { data: track } = await admin
    .from("tracks")
    .select("id, title, artist_id, artists ( user_id )")
    .eq("id", id)
    .maybeSingle();

  if (!track) {
    throw new Error("Track not found.");
  }

  await admin
    .from("tracks")
    .update({ frozen: false, frozen_reason: null, frozen_at: null })
    .eq("id", id);

  const artistUserId = (track as any).artists?.user_id;
  if (artistUserId) {
    await createNotification(admin, {
      userId: artistUserId,
      type: "track_unfrozen",
      title: `Your track "${track.title}" is back up on Fyby`,
      link: "/dashboard/catalog",
    });
  }

  await logAdminAction(me.email, "Unfroze song", `"${track.title}"`);
  revalidatePath("/admin");
  revalidatePath("/admin/moderation");
  revalidatePath("/dashboard/catalog");
  revalidatePath("/");
  revalidatePath("/ai-music");
  revalidatePath(`/artists/${track.artist_id}`);
}

// Back office "Pay now" for money owed to an artist (lib/stripe/owed.ts).
// Same transfers the artist's own dashboard sends automatically; this lets
// the team push it without waiting for the artist to log in.
export async function payOwedToArtist(formData: FormData) {
  const me = await requireAdmin();
  const artistId = String(formData.get("artistId") ?? "");
  if (!artistId) throw new Error("Missing artist.");
  const { settleOwedToArtist, totalCents } = await import("@/lib/stripe/owed");
  const { payoutsReady } = await import("@/lib/stripe/accountStatus");
  const db = createServiceRoleClient();
  const { data: artist } = await db.from("artists").select("stripe_account_id").eq("id", artistId).maybeSingle();
  if (!(await payoutsReady((artist as any)?.stripe_account_id))) {
    throw new Error("This artist hasn't finished Stripe setup, so nothing can be sent yet.");
  }
  const result = await settleOwedToArtist(artistId);
  await logAdminAction(
    me.email,
    "Paid owed artist payouts",
    `artist ${artistId}: sent $${(totalCents(result.paid) / 100).toFixed(2)} (${result.paid.length} sales), ${result.failed.length} failed`
  );
  revalidatePath("/admin");
}

// One-time setup: tell Printful where to send shipping updates
// (lib/printful.ts). Safe to run again -- it just replaces Printful's URL.
export async function registerPrintfulWebhookAction() {
  const me = await requireAdmin();
  const { registerPrintfulWebhook } = await import("@/lib/printful");
  const result = await registerPrintfulWebhook();
  await logAdminAction(
    me.email,
    result.ok ? "Registered Printful webhook" : "Printful webhook registration failed",
    result.ok ? `events: ${result.types.join(", ")}` : result.error
  );
  revalidatePath("/admin");
}
