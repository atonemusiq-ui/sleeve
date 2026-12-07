// Plain constants for the new-artist wizard, kept apart from lib/onboarding.ts
// (which talks to Stripe) so client components can import them.

export const STEPS = ["profile", "song", "credits", "payouts", "live"] as const;
export type Step = (typeof STEPS)[number];

// Set by "finish later" on /welcome for existing artists marked "resume"
// (see lib/onboarding.ts, middleware.ts).
export const SETUP_LATER_COOKIE = "fyby_setup_later";

export const STEP_LABELS: Record<Step, string> = {
  profile: "Your profile",
  song: "First song",
  credits: "Credits & rights",
  payouts: "Get paid",
  live: "You're live",
};

// Shown next to the required checkbox on the credits step, and saved (with
// the time it was accepted) on the account. Have a lawyer review this
// wording before relying on it.
export const CREDITS_ATTESTATION_TEXT =
  "I confirm I own or control the rights to this song, and that everyone who is owed a share of its sales is listed in its splits. I understand Fyby is not responsible for music I upload without the rights to it, and that songs reported for infringement can be removed and their earnings held.";

export const CREDITS_TEXT_VERSION = "2026-12-07";

