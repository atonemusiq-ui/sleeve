import { createHmac, timingSafeEqual } from "crypto";
import { waitUntil } from "@vercel/functions";
import { siteOrigin } from "@/lib/siteUrl";

// Making a video takes ten seconds or more, so uploads don't wait for it:
// they hand the job to /api/song-video, which has ffmpeg and its own time
// limit. The body is signed so only Fyby's own server can queue one.

export type SongVideoJob = {
  trackId: string;
  // Who to email it to (the person who uploaded it); null = just make it.
  emailUserId: string | null;
  forAlbum?: boolean;
};

export const JOB_HEADER = "x-fyby-job";

function sign(body: string): string {
  return createHmac("sha256", `song-video:${process.env.SUPABASE_SERVICE_ROLE_KEY}`).update(body).digest("hex");
}

export function isSignedJob(body: string, signature: string | null): boolean {
  if (!signature || !process.env.SUPABASE_SERVICE_ROLE_KEY) return false;
  const a = Buffer.from(sign(body));
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Never throws and never holds up the caller.
export function queueSongVideo(job: SongVideoJob): void {
  const body = JSON.stringify(job);
  const request = fetch(`${siteOrigin()}/api/song-video`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [JOB_HEADER]: sign(body) },
    body,
    cache: "no-store",
  })
    .then((res) => {
      if (!res.ok) console.error(`[song video] job for ${job.trackId} answered ${res.status}`);
    })
    .catch((err) => console.error(`[song video] couldn't start the job for ${job.trackId}:`, err?.message));
  waitUntil(request);
}
