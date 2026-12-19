"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { HOOK_PREVIEW_SUFFIX } from "@/lib/findHook";
import { generatePreviewClip } from "@/lib/generatePreviewClip";
import { createClient } from "@/lib/supabase/client";
import { replacePreview } from "@/app/actions/tracks";
import { songVideoCaption } from "@/lib/songVideo/caption";

// "Song video" for a song in the Artist Studio catalog (TrackList.tsx).
//
// 1. A 30-second vertical video (1080x1920 MP4): cover art with the Fyby
//    logo, title, artist and "Buy it on Fyby" over the song's snippet. Fyby's
//    server makes it when the song is uploaded and emails it to the artist
//    (lib/songVideo); opening this panel shows it, or makes it for songs
//    uploaded before this existed or changed since.
// 2. A link to app/s/[trackId]: the snippet plus a Buy button. Links inside a
//    video can't be tapped, so the link goes in the caption, bio or a Story
//    link sticker.

export default function ShareSnippetPanel({
  trackId,
  title,
  artistName,
  previewUrl,
  isPreorder = false,
  justUploaded = false,
  videoAccess,
  artistId,
  playUrl,
}: {
  trackId: string;
  title: string;
  artistName: string;
  previewUrl: string | null;
  isPreorder?: boolean;
  // The upload is already making this song's video; wait for that one.
  justUploaded?: boolean;
  // lib/songVideo/plan.ts: "free" = everyone, for now; "locked" = needs a
  // paid plan this artist doesn't have.
  videoAccess: "free" | "included" | "locked";
  // For "Update snippet": the artist's folder and a signed link to their own
  // full song, so the preview can be re-made (30 sec, starting at the hook).
  artistId?: string;
  playUrl?: string | null;
}) {
  const router = useRouter();
  const [remaking, setRemaking] = useState<"idle" | "working" | "done" | "error">("idle");
  const [remakeMessage, setRemakeMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState<"link" | "caption" | null>(null);
  const [status, setStatus] = useState<"idle" | "making" | "ready" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [video, setVideo] = useState<{ url: string; fileName: string } | null>(null);
  // The video as a file, fetched ahead of time: phones only open the share
  // sheet if it's ready the moment the button is tapped.
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [emailState, setEmailState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [emailMessage, setEmailMessage] = useState<string | null>(null);
  const started = useRef(false);

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const link = `${origin}/s/${trackId}`;
  const caption = songVideoCaption(title, artistName, link, isPreorder);

  const loadVideo = useCallback(
    async (waitForUpload: boolean) => {
      setStatus("making");
      setMessage(null);
      setVideoFile(null);
      try {
        const res = await fetch("/api/song-video", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ trackId, justUploaded: waitForUpload }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.url) throw new Error(data.error ?? "Couldn't make the video. Please try again.");
        setVideo({ url: data.url, fileName: data.fileName });
        setStatus("ready");
        const blob = await fetch(data.url).then((r) => (r.ok ? r.blob() : null));
        if (blob) setVideoFile(new File([blob], data.fileName, { type: "video/mp4" }));
      } catch (err: any) {
        setStatus((now) => (now === "ready" ? now : "error"));
        setMessage(err?.message ?? "Couldn't make the video. Please try again.");
      }
    },
    [trackId]
  );

  // Opening the panel is enough: no button to press.
  useEffect(() => {
    if (started.current || !previewUrl || videoAccess === "locked") return;
    started.current = true;
    loadVideo(justUploaded);
  }, [loadVideo, previewUrl, videoAccess, justUploaded]);

  async function emailVideo() {
    setEmailState("sending");
    setEmailMessage(null);
    try {
      const res = await fetch("/api/song-video", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trackId, email: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Couldn't send the email. Please try again.");
      setEmailState("sent");
      setEmailMessage(`Sent to ${data.emailed}.`);
    } catch (err: any) {
      setEmailState("error");
      setEmailMessage(err?.message ?? "Couldn't send the email. Please try again.");
    }
  }

  async function copy(text: string, which: "link" | "caption") {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      window.prompt("Copy this:", text);
    }
  }

  async function shareLink() {
    if (navigator.share) {
      try {
        await navigator.share({ title: `${title} by ${artistName}`, text: caption, url: link });
        return;
      } catch (err: any) {
        if (err?.name === "AbortError") return;
      }
    }
    copy(link, "link");
  }

  // Songs uploaded before snippets were 30 seconds (and started at the
  // hook) still have the old 15-second clip from the top of the song.
  async function remakePreview() {
    if (!artistId || !playUrl) return;
    setRemaking("working");
    setRemakeMessage("Finding the hook and making a new 30-second snippet…");
    try {
      const res = await fetch(playUrl);
      if (!res.ok) throw new Error("download");
      const clip = await generatePreviewClip(await res.blob());
      const supabase = createClient();
      const path = `${artistId}/${Date.now()}${HOOK_PREVIEW_SUFFIX}`;
      const { error } = await supabase.storage.from("track-previews").upload(path, clip);
      if (error) throw error;
      const url = supabase.storage.from("track-previews").getPublicUrl(path).data.publicUrl;
      const result = await replacePreview(trackId, url);
      if (result.error) throw new Error(result.error);
      setRemaking("done");
      setRemakeMessage("Done. Your song link and video now use the new 30-second clip.");
      router.refresh();
      if (videoAccess !== "locked") loadVideo(false);
    } catch (err) {
      console.error("Remaking preview failed:", err);
      setRemaking("error");
      setRemakeMessage("Couldn't update the snippet. Refresh the page and try again.");
    }
  }

  async function shareVideo() {
    if (!video) return;
    const data = videoFile ? { files: [videoFile], title: `${title} by ${artistName}`, text: caption } : null;
    if (data && navigator.canShare?.(data)) {
      try {
        await navigator.share(data);
        return;
      } catch (err: any) {
        if (err?.name === "AbortError") return;
      }
    }
    window.location.href = downloadHref;
  }

  const downloadHref = video ? `${video.url}?download=${encodeURIComponent(video.fileName)}` : "#";
  const btn = "font-mono text-xs px-3 py-1.5 rounded border border-gold/40 text-gold hover:bg-gold/10 disabled:opacity-40";

  return (
    <div className="flex flex-col gap-3 border border-paper/15 rounded px-3 py-3 bg-paper/5">
      <div className="flex flex-col gap-3">
        <div>
          <p className="font-display text-base text-gold">🎬 Your song video</p>
          <p className="font-mono text-xs text-paper/70 mt-1">
            30 seconds of your song with your cover, ready for Instagram, TikTok, Facebook and YouTube Shorts.
          </p>
          {videoAccess === "free" && (
            <p className="font-mono text-[11px] text-paper/60 mt-1">
              Free for every artist right now. After launch, it comes with the Artist and Pro plans.
            </p>
          )}
        </div>

        {videoAccess === "locked" ? (
          <p className="font-mono text-xs text-paper/80">
            <span>Song videos come with the Artist and Pro plans.</span>{" "}
            <Link href="/dashboard/subscription" className="text-gold hover:underline">
              See plans
            </Link>
          </p>
        ) : !previewUrl ? (
          <p className="font-mono text-xs text-paper/70">
            This song doesn&apos;t have a snippet yet. Tap Edit and use &quot;Replace song file&quot; with the same file to
            make one.
          </p>
        ) : status === "making" || status === "idle" ? (
          <p role="status" className="font-mono text-xs text-paper/80 animate-pulse">
            Making your video. This takes about 20 seconds…
          </p>
        ) : status === "error" ? (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="font-mono text-xs text-rust">
              {message}
            </p>
            <button type="button" onClick={() => loadVideo(false)} className={btn}>
              Try again
            </button>
          </div>
        ) : (
          video && (
            <div className="flex flex-col sm:flex-row gap-4">
              <video
                src={video.url}
                controls
                playsInline
                preload="metadata"
                className="w-44 aspect-[9/16] rounded-lg border border-paper/15 bg-black flex-shrink-0"
              />
              <div className="flex flex-col gap-3 items-start">
                <button
                  type="button"
                  onClick={shareVideo}
                  className="font-mono text-sm px-4 py-2.5 rounded bg-gold text-ink font-medium hover:opacity-90"
                >
                  Share or save video
                </button>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => copy(caption, "caption")} className={btn}>
                    {copied === "caption" ? "Caption copied!" : "Copy caption"}
                  </button>
                  <a href={downloadHref} className={btn}>
                    Download
                  </a>
                  <button type="button" onClick={emailVideo} disabled={emailState === "sending"} className={btn}>
                    {emailState === "sending" ? "Sending…" : "Email it to me"}
                  </button>
                </div>
                {emailMessage && (
                  <p role="status" className={`font-mono text-[11px] ${emailState === "error" ? "text-rust" : "text-forest"}`}>
                    {emailMessage}
                  </p>
                )}
                <p className="font-mono text-[11px] text-paper/60 max-w-sm">
                  Post the video and paste the caption. It has the link where fans buy your song. Instagram and TikTok
                  captions can&apos;t be tapped, so put the link in your bio or on a Story link sticker too.
                </p>
              </div>
            </div>
          )
        )}
      </div>

      <div className="flex flex-col gap-2">
        <p className="font-mono text-[11px] uppercase tracking-wider text-paper/50">Link to buy your song</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={shareLink} className={btn}>
            Share link
          </button>
          <button type="button" onClick={() => copy(link, "link")} className={btn}>
            {copied === "link" ? "Link copied!" : "Copy link"}
          </button>
        </div>
        <p className="font-mono text-[11px] text-paper/40 break-all">{link}</p>
      </div>

      {artistId && playUrl && (
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={remakePreview} disabled={remaking === "working"} className={btn}>
              {remaking === "working" ? "Updating snippet…" : "Update snippet (30 sec, starts at the hook)"}
            </button>
          </div>
          {remakeMessage ? (
            <p className={`font-mono text-[11px] ${remaking === "error" ? "text-rust" : "text-paper/50"}`}>{remakeMessage}</p>
          ) : (
            <p className="font-mono text-[11px] text-paper/40">
              Uploaded this song before snippets were 30 seconds? Tap once to remake it.
            </p>
          )}
        </div>
      )}

    </div>
  );
}
