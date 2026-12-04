// Who is asking the Ask Fyby helper, and how far along their setup is.
// Shared by the helper API (app/api/helper/route.ts) and the Artist Studio
// checklist (app/dashboard/SetupChecklist.tsx) so both always agree on what
// "done" means.
import { createClient } from "@/lib/supabase/server";
import { payoutsReady } from "@/lib/stripe/accountStatus";

// The only places the helper may send someone. The model picks an action by
// key ([[go:payouts]]); it can never invent a URL.
export const HELPER_ACTIONS = {
  payouts: { href: "/dashboard#payouts", label: "Go to Payouts" },
  photo: { href: "/dashboard?edit=photos#photos", label: "Add photo & bio" },
  upload: { href: "/dashboard/library", label: "Open my Music Library" },
  plan: { href: "/dashboard/subscription", label: "See plans" },
  studio: { href: "/dashboard", label: "Open Artist Studio" },
  library: { href: "/library", label: "Open my Library" },
  signup: { href: "/signup", label: "Sign up" },
  login: { href: "/login", label: "Log in" },
  reset: { href: "/forgot-password", label: "Reset password" },
  connect: { href: "/connect/me", label: "Open Fyby Connect" },
  merch: { href: "/dashboard/merch", label: "Open Merch" },
  vendor: { href: "/vendor", label: "Open Vendor storefront" },
} as const;

export type HelperActionKey = keyof typeof HELPER_ACTIONS;

export function isHelperAction(key: string): key is HelperActionKey {
  return Object.prototype.hasOwnProperty.call(HELPER_ACTIONS, key);
}

export type SetupStep = {
  key: string;
  label: string;
  done: boolean;
  action: HelperActionKey | null;
  // What the checklist's "Ask Fyby" button asks the helper for this step.
  question: string;
};

export type HelperContext = {
  signedIn: boolean;
  userId: string | null;
  email: string | null;
  role: "artist" | "fan" | null;
  name: string | null;
  steps: SetupStep[]; // artists only; empty for fans and visitors
  doneCount: number;
  next: SetupStep | null;
};

// An artist's setup steps, in order. Artist Studio already loads all of this,
// so it calls this directly instead of getHelperContext.
export function buildArtistSteps(a: {
  bioPhotoUrl: unknown;
  bio: unknown;
  stripeAccountId: unknown;
  payoutsReady: boolean;
  trackCount: number;
}): SetupStep[] {
  return [
    {
      key: "account",
      label: "Create your account",
      done: true,
      action: null,
      question: "What can I do on Fyby?",
    },
    {
      key: "photo",
      label: "Add a profile photo",
      done: Boolean(a.bioPhotoUrl),
      action: "photo",
      question: "How do I add my profile photo?",
    },
    {
      key: "bio",
      label: "Write your bio",
      done: typeof a.bio === "string" && a.bio.trim().length > 0,
      action: "photo",
      question: "Help me write a short artist bio.",
    },
    {
      key: "payouts",
      label: "Connect payouts so you get paid",
      done: a.payoutsReady,
      action: "payouts",
      question: a.stripeAccountId
        ? "My payouts say setup incomplete. What do I do?"
        : "How do I connect payouts so I get paid?",
    },
    {
      key: "song",
      label: "Release your first song",
      done: a.trackCount > 0,
      action: "upload",
      question: "Walk me through releasing my first song.",
    },
  ];
}

export async function getHelperContext(): Promise<HelperContext> {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const empty: HelperContext = {
    signedIn: false,
    userId: null,
    email: null,
    role: null,
    name: null,
    steps: [],
    doneCount: 0,
    next: null,
  };
  if (!user) return empty;

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, display_name")
    .eq("id", user.id)
    .single();

  const base: HelperContext = {
    ...empty,
    signedIn: true,
    userId: user.id,
    email: user.email ?? null,
    role: profile?.role === "artist" ? "artist" : "fan",
    name: profile?.display_name ?? null,
  };
  if (base.role !== "artist") return base;

  const { data: artist } = await supabase
    .from("artists")
    .select("id, bio, bio_photo_url, stripe_account_id")
    .eq("user_id", user.id)
    .single();

  const [ready, tracks] = await Promise.all([
    payoutsReady((artist as any)?.stripe_account_id),
    artist?.id
      ? supabase.from("tracks").select("id", { count: "exact", head: true }).eq("artist_id", artist.id)
      : Promise.resolve({ count: 0 } as { count: number | null }),
  ]);

  const steps = buildArtistSteps({
    bioPhotoUrl: (artist as any)?.bio_photo_url,
    bio: artist?.bio,
    stripeAccountId: (artist as any)?.stripe_account_id,
    payoutsReady: ready,
    trackCount: tracks.count ?? 0,
  });

  const doneCount = steps.filter((s) => s.done).length;
  return { ...base, steps, doneCount, next: steps.find((s) => !s.done) ?? null };
}
