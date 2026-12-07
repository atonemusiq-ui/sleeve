import type { SupabaseClient, User } from "@supabase/supabase-js";
import { STEPS, type Step } from "@/lib/onboardingCopy";
import { payoutStatus } from "@/lib/stripe/accountStatus";

// New-artist setup wizard (app/welcome). Every artist who signs up is marked
// app_metadata.onboarding = "pending" (app/actions/auth.ts) and is sent to
// /welcome instead of the dashboard (middleware.ts) until every required
// step below is done. Their public page stays hidden (artists.is_active =
// false) until then, so nobody lands on a half-built profile.
//
// Progress is worked out from the real data (photo saved, song uploaded,
// Stripe status), so an artist who leaves halfway comes back to the exact
// step they stopped on. Only the credits answer is stored separately, in
// app_metadata (server-only, the artist can't edit it from the browser).
//
// Artists who joined before the wizard existed have no `onboarding` flag:
// they aren't forced through it, but the dashboard shows a "finish setting up"
// banner linking here until the same steps are done.
//
// Existing artists who hadn't finished setting up can be marked "resume"
// (scripts/mark-unfinished-artists.sql). Like "pending", logging in takes
// them to their next step here instead of the dashboard, but their public
// page is NOT hidden (they may already have songs on sale), and they can
// choose "finish later" to reach the dashboard for the rest of that browser
// session (SETUP_LATER_COOKIE, middleware.ts).

export { STEPS, STEP_LABELS, CREDITS_ATTESTATION_TEXT, CREDITS_TEXT_VERSION, SETUP_LATER_COOKIE } from "@/lib/onboardingCopy";
export type { Step } from "@/lib/onboardingCopy";

export type OnboardingFlag = "pending" | "resume" | "done" | null;

export type CreditsRecord = {
  trackId: string;
  sole: boolean;
  acceptedAt: string;
  textVersion: string;
};

export type OnboardingState = {
  flag: OnboardingFlag;
  artistId: string;
  displayName: string;
  isActive: boolean;
  photoUrl: string | null;
  bio: string | null;
  galleryUrls: string[];
  firstTrack: { id: string; title: string } | null;
  creditsDone: boolean;
  payouts: "ready" | "pending" | "started" | "none";
  done: Record<Exclude<Step, "live">, boolean>;
  firstIncomplete: Step;
  completedCount: number;
};

export function onboardingFlag(user: Pick<User, "app_metadata"> | null | undefined): OnboardingFlag {
  const v = (user?.app_metadata as Record<string, unknown> | undefined)?.onboarding;
  return v === "pending" || v === "resume" || v === "done" ? v : null;
}

export async function getOnboardingState(supabase: SupabaseClient, user: User): Promise<OnboardingState | null> {
  const [{ data: profile }, { data: artist }] = await Promise.all([
    supabase.from("profiles").select("display_name").eq("id", user.id).maybeSingle(),
    supabase
      .from("artists")
      .select("id, bio, bio_photo_url, gallery_urls, stripe_account_id, is_active")
      .eq("user_id", user.id)
      .maybeSingle(),
  ]);
  if (!artist) return null;

  const { data: firstTracks } = await supabase
    .from("tracks")
    .select("id, title")
    .eq("artist_id", artist.id)
    .order("created_at", { ascending: true })
    .limit(1);
  const firstTrack = firstTracks?.[0] ?? null;

  const credits = (user.app_metadata as Record<string, unknown>)?.onboarding_credits as CreditsRecord | undefined;
  // Any recorded answer counts once a song exists; it's tied to whichever
  // song was first when the artist answered.
  const creditsDone = Boolean(firstTrack && credits?.acceptedAt);

  const status = await payoutStatus(artist.stripe_account_id);
  const payouts: OnboardingState["payouts"] =
    status === "active" ? "ready" : status === "pending" ? "pending" : artist.stripe_account_id ? "started" : "none";

  const done = {
    profile: Boolean(artist.bio_photo_url),
    song: Boolean(firstTrack),
    credits: creditsDone,
    // "pending" = details sent, Stripe is still reviewing. That can take a
    // while, so it doesn't block going live; payouts start once it clears
    // (money waits as "owed" until then, see lib/stripe/owed.ts).
    payouts: payouts === "ready" || payouts === "pending",
  };

  const firstIncomplete: Step = (["profile", "song", "credits", "payouts"] as const).find((s) => !done[s]) ?? "live";

  return {
    flag: onboardingFlag(user),
    artistId: artist.id,
    displayName: profile?.display_name ?? "",
    isActive: artist.is_active !== false,
    photoUrl: artist.bio_photo_url ?? null,
    bio: artist.bio ?? null,
    galleryUrls: (artist.gallery_urls as string[] | null) ?? [],
    firstTrack,
    creditsDone,
    payouts,
    done,
    firstIncomplete,
    completedCount: Object.values(done).filter(Boolean).length,
  };
}

export function parseStep(value: string | undefined | null): Step | null {
  return (STEPS as readonly string[]).includes(value ?? "") ? (value as Step) : null;
}
