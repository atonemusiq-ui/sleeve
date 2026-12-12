// "Soul Made" — an artist's own, opt-in promise that a track was made with
// no AI at all. Different from ai_disclosure = 'human' (lib/aiDisclosure.ts),
// which is just the default answer and shows nothing: this is a checkbox the
// artist ticks on purpose at upload, stored in tracks.no_ai, and it gets its
// own badge plus its own browse row/filter on the storefront and Discover.
//
// The name is kept in this one file (plus the matching translation keys
// `soulMade.*` in lib/i18n/messages) so it can be renamed without touching
// any component or the database column.
export const SOUL_MADE_NAME = "Soul Made";
export const SOUL_MADE_TAGLINE = "No AI";

// Shown next to the upload checkbox.
export const SOUL_MADE_CHECKBOX_TEXT =
  "I made this song with no AI — no AI vocals, instruments, writing, mixing or mastering.";

// A track can only carry the Soul Made label when its AI disclosure is
// "human"; any AI answer clears it.
export function canBeSoulMade(aiDisclosure: string | null | undefined): boolean {
  return aiDisclosure === "human";
}

export function isSoulMade(track: { no_ai?: boolean | null; ai_disclosure?: string | null }): boolean {
  return Boolean(track.no_ai) && canBeSoulMade(track.ai_disclosure ?? "human");
}
