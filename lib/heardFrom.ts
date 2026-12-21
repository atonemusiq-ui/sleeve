// "How did you hear about us?" on /signup. Saved on the account as
// user_metadata.heard_from, next to signup_source (lib/signupSource.ts).
// signup_source only exists when someone arrives through a tagged
// getfyby.com/mic link; this is what they tell us themselves, so sign-ups can
// still be traced when they typed the address in or the tag was lost.
export const HEARD_FROM = [
  "instagram",
  "facebook",
  "tiktok",
  "youtube",
  "email",
  "friend",
  "atone",
  "search",
  "other",
] as const;

export type HeardFrom = (typeof HEARD_FROM)[number];

// Anything that isn't one of our own options is dropped rather than saved.
export function parseHeardFrom(value: FormDataEntryValue | null): HeardFrom | null {
  return HEARD_FROM.find((option) => option === value) ?? null;
}
