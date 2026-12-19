import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { createNotification } from "@/lib/notifications";
import { sendSongVideoEmail } from "@/lib/email";
import { managingLink } from "@/lib/labels";
import { siteOrigin } from "@/lib/siteUrl";
import { isUuid } from "@/lib/uuid";
import { withinLimits } from "@/lib/security/rateLimit";
import {
  getSongVideo,
  loadSongForVideo,
  songVideoExists,
  songVideoFileName,
  songVideoUrl,
  type SongForVideo,
} from "@/lib/songVideo";
import { songVideoCaption } from "@/lib/songVideo/caption";
import { canUseSongVideos } from "@/lib/songVideo/plan";
import { JOB_HEADER, isSignedJob, type SongVideoJob } from "@/lib/songVideo/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Makes a song's video (lib/songVideo). Called two ways:
//   - by Fyby's own server right after an upload (a signed job), which also
//     emails it to the uploader;
//   - by the song's "Song video" panel, for the signed-in artist or a label
//     that manages them. `email: true` sends it to their own address.
export async function POST(req: Request) {
  const body = await req.text();
  let input: any;
  try {
    input = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  if (!isUuid(input?.trackId)) return NextResponse.json({ error: "Bad request" }, { status: 400 });

  const song = await loadSongForVideo(input.trackId);

  if (isSignedJob(body, req.headers.get(JOB_HEADER))) {
    const job = input as SongVideoJob;
    if (!song || !canUseSongVideos(song.plan)) return NextResponse.json({ skipped: true });
    try {
      const video = await getSongVideo(song);
      if (job.emailUserId) await emailVideo(song, video, job.emailUserId, Boolean(job.forAlbum));
      return NextResponse.json({ ok: true });
    } catch (err: any) {
      console.error(`[song video] ${song.id} failed:`, err?.message);
      return NextResponse.json({ error: "failed" }, { status: 500 });
    }
  }

  const {
    data: { user },
  } = await createClient().auth.getUser();
  if (!user) return NextResponse.json({ error: "Please log in again." }, { status: 401 });
  if (!song) return NextResponse.json({ error: "This song doesn't have a snippet to make a video from yet." }, { status: 404 });
  if (song.artistUserId !== user.id && !(await managingLink(user.id, song.artistId))) {
    return NextResponse.json({ error: "That song doesn't belong to your account." }, { status: 403 });
  }
  if (!canUseSongVideos(song.plan)) {
    return NextResponse.json({ error: "Song videos are part of the Artist and Pro plans.", upgrade: true }, { status: 402 });
  }
  if (!(await withinLimits([{ bucket: `song_video:user:${user.id}`, limit: 60, windowSeconds: 60 * 60 }]))) {
    return NextResponse.json({ error: "That's a lot of videos at once. Please try again in a little while." }, { status: 429 });
  }

  try {
    // Just uploaded: the job from the upload is already making this one, so
    // give it a chance to finish instead of making it twice.
    if (input.justUploaded) {
      for (let i = 0; i < 10 && !(await songVideoExists(song)); i++) await sleep(2500);
    }
    if (input.email) {
      const sent = await emailVideo(song, await getSongVideo(song), user.id, false);
      if (!sent) return NextResponse.json({ error: "Couldn't send the email. Please try again." }, { status: 502 });
      return NextResponse.json({ emailed: user.email });
    }
    if (!(await songVideoExists(song))) await getSongVideo(song);
    return NextResponse.json({ url: songVideoUrl(song), fileName: songVideoFileName(song.title) });
  } catch (err: any) {
    console.error(`[song video] ${song.id} failed:`, err?.message);
    return NextResponse.json({ error: "Couldn't make the video. Please try again." }, { status: 500 });
  }
}

async function emailVideo(song: SongForVideo, video: Buffer, userId: string, forAlbum: boolean): Promise<boolean> {
  const admin = createServiceRoleClient();
  const { data } = await admin.auth.admin.getUserById(userId);
  const to = data?.user?.email;
  if (!to) return false;
  const site = siteOrigin();
  const fileName = songVideoFileName(song.title);
  // Labels manage songs from their own page.
  const songPath =
    userId === song.artistUserId ? `/dashboard/catalog?video=${song.id}#track-${song.id}` : "/dashboard/label";
  const result = await sendSongVideoEmail({
    to,
    songTitle: song.title,
    albumTitle: forAlbum ? song.albumTitle : null,
    caption: songVideoCaption(song.title, song.artistName, `${site}/s/${song.id}`, song.isPreorder),
    downloadUrl: `${songVideoUrl(song)}?download=${encodeURIComponent(fileName)}`,
    songPageUrl: `${site}${songPath}`,
    video,
    fileName,
  });
  await createNotification(admin, {
    userId,
    type: "song_video",
    title: `Your video for "${song.title}" is ready to post`,
    body: result.sent ? `We emailed it to ${to}. Post it with your song link so fans can buy it.` : "Get it in your catalog and post it with your song link.",
    link: songPath,
  });
  return result.sent;
}
