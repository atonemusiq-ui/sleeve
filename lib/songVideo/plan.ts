import type { Plan } from "@/lib/plans";

// Song videos (lib/songVideo): who can use them.
//
// Free for every artist until launch, then part of the paid plans (Artist and
// Pro). "Launch" is the moment FYBY_PHASE is set in Vercel (lib/phases.ts), so
// nothing else has to be changed that day. To keep them free after launch, set
// SONG_VIDEOS_FREE=true.
export function songVideosFreeForNow(): boolean {
  return process.env.SONG_VIDEOS_FREE === "true" || !process.env.FYBY_PHASE;
}

export function canUseSongVideos(plan: Plan): boolean {
  return songVideosFreeForNow() || plan !== "free";
}
