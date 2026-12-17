"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PREVIEW_SECONDS, HOOK_PREVIEW_SUFFIX } from "@/lib/findHook";
import { generatePreviewClip } from "@/lib/generatePreviewClip";
import { createClient } from "@/lib/supabase/client";
import { replacePreview } from "@/app/actions/tracks";

// "Share snippet" for a song in the Artist Studio catalog (TrackList.tsx).
//
// 1. A link to app/s/[trackId]: the 30-second preview plus a Buy button,
//    with a ready-to-paste caption.
// 2. A 30-second vertical video (1080x1920) made right here in the browser:
//    the cover art, title and artist over the preview clip, with "get the
//    full song on Fyby" at the bottom. Instagram, TikTok and Snapchat don't
//    take a bare audio file or make links in posts clickable, so the video
//    goes in the post and the link goes in the caption / bio / story link
//    sticker. Nobody has to post the whole song.
//
// The video is recorded in real time (canvas + Web Audio -> MediaRecorder),
// so making one takes about 30 seconds. Nothing is uploaded anywhere.

const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;
const MAX_SECONDS = PREVIEW_SECONDS;

// MP4 first: Instagram won't take WebM. Safari and recent Chrome can record
// MP4; older Chrome/Firefox fall back to WebM (fine for TikTok).
const MIME_CANDIDATES = [
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4;codecs=avc1,mp4a",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
];

function pickMimeType(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  for (const type of MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return null;
}

function fileSlug(text: string): string {
  return (
    text
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .toLowerCase()
      .slice(0, 40) || "song"
  );
}

async function loadImage(url: string): Promise<HTMLImageElement | null> {
  try {
    // Fetched into a same-origin blob URL so drawing it doesn't "taint" the
    // canvas (a tainted canvas can't be recorded).
    const res = await fetch(url);
    if (!res.ok) return null;
    const objectUrl = URL.createObjectURL(await res.blob());
    return await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = objectUrl;
    });
  } catch {
    return null;
  }
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth || !line) {
      line = next;
    } else {
      lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    }
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length === maxLines && words.join(" ") !== lines.join(" ")) {
    let last = lines[maxLines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last}…`;
  }
  return lines;
}

function drawFrame(
  ctx: CanvasRenderingContext2D,
  opts: { cover: HTMLImageElement | null; title: string; artistName: string; host: string; progress: number; level: number }
) {
  const { cover, title, artistName, host, progress, level } = opts;

  // Background: the cover, blown up and darkened, or plain ink.
  ctx.fillStyle = "#0d0d0d";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  if (cover) {
    ctx.save();
    ctx.filter = "blur(40px) brightness(0.45)";
    const scale = Math.max(WIDTH / cover.width, HEIGHT / cover.height) * 1.15;
    const w = cover.width * scale;
    const h = cover.height * scale;
    ctx.drawImage(cover, (WIDTH - w) / 2, (HEIGHT - h) / 2, w, h);
    ctx.restore();
  }
  ctx.fillStyle = "rgba(0,0,0,0.25)";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // Top label.
  ctx.textAlign = "center";
  ctx.fillStyle = "#d4a843";
  ctx.font = "600 40px ui-monospace, Menlo, monospace";
  ctx.fillText("NEW MUSIC ON FYBY", WIDTH / 2, 250);

  // Cover art, gently pulsing with the music.
  const size = 760 * (1 + level * 0.03);
  const x = (WIDTH - size) / 2;
  const y = 380 + (760 - size) / 2;
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.6)";
  ctx.shadowBlur = 60;
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, 36);
  ctx.closePath();
  ctx.fillStyle = "#1a1a1a";
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, 36);
  ctx.clip();
  if (cover) {
    const s = Math.max(size / cover.width, size / cover.height);
    const w = cover.width * s;
    const h = cover.height * s;
    ctx.drawImage(cover, x + (size - w) / 2, y + (size - h) / 2, w, h);
  } else {
    ctx.fillStyle = "#f5f0e6";
    ctx.font = "300px serif";
    ctx.fillText("♪", WIDTH / 2, y + size * 0.68);
  }
  ctx.restore();

  // Title and artist.
  ctx.fillStyle = "#f5f0e6";
  ctx.font = "700 76px Georgia, 'Times New Roman', serif";
  const titleLines = wrapLines(ctx, title, WIDTH - 160, 2);
  let ty = 1280;
  for (const line of titleLines) {
    ctx.fillText(line, WIDTH / 2, ty);
    ty += 90;
  }
  ctx.fillStyle = "rgba(245,240,230,0.75)";
  ctx.font = "400 52px system-ui, -apple-system, sans-serif";
  ctx.fillText(wrapLines(ctx, artistName, WIDTH - 160, 1)[0] ?? "", WIDTH / 2, ty + 10);

  // Progress bar.
  const barX = 140;
  const barW = WIDTH - 280;
  const barY = 1560;
  ctx.fillStyle = "rgba(245,240,230,0.2)";
  ctx.beginPath();
  ctx.roundRect(barX, barY, barW, 10, 5);
  ctx.fill();
  ctx.fillStyle = "#d4a843";
  ctx.beginPath();
  ctx.roundRect(barX, barY, Math.max(10, barW * progress), 10, 5);
  ctx.fill();

  // Call to action.
  ctx.fillStyle = "#f5f0e6";
  ctx.font = "600 50px system-ui, -apple-system, sans-serif";
  ctx.fillText("Get the full song on Fyby", WIDTH / 2, 1700);
  ctx.fillStyle = "#d4a843";
  ctx.font = "500 44px ui-monospace, Menlo, monospace";
  ctx.fillText(`${host} · link in bio`, WIDTH / 2, 1775);
}

export default function ShareSnippetPanel({
  trackId,
  title,
  artistName,
  coverUrl,
  previewUrl,
  artistId,
  playUrl,
}: {
  trackId: string;
  title: string;
  artistName: string;
  coverUrl: string | null;
  previewUrl: string | null;
  // For "Update snippet": the artist's folder and a signed link to their own
  // full song, so the preview can be re-made (30 sec, starting at the hook).
  artistId?: string;
  playUrl?: string | null;
}) {
  const router = useRouter();
  const [remaking, setRemaking] = useState<"idle" | "working" | "done" | "error">("idle");
  const [remakeMessage, setRemakeMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState<"link" | "caption" | null>(null);
  const [status, setStatus] = useState<"idle" | "making" | "done" | "error">("idle");
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [video, setVideo] = useState<{ url: string; file: File } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const host = typeof window !== "undefined" ? window.location.host.replace(/^www\./, "") : "getfyby.com";
  const link = `${origin}/s/${trackId}`;
  const caption = `New music: "${title}" by ${artistName} 🎶 Hear a snippet and get the full song on Fyby: ${link}`;

  useEffect(() => {
    return () => {
      if (video) URL.revokeObjectURL(video.url);
    };
  }, [video]);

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

  async function makeVideo() {
    if (!previewUrl) return;
    const mimeType = pickMimeType();
    const canvas = canvasRef.current;
    if (!mimeType || !canvas || typeof canvas.captureStream !== "function") {
      setStatus("error");
      setMessage("This browser can't make videos. Try Chrome or Safari on your phone or computer.");
      return;
    }

    // Created inside the tap so the browser lets audio start.
    const AudioCtx: typeof AudioContext = window.AudioContext || (window as any).webkitAudioContext;
    const audioCtx = new AudioCtx();
    audioCtx.resume().catch(() => {});

    setStatus("making");
    setMessage("Getting your snippet ready…");
    setProgress(0);
    if (video) {
      URL.revokeObjectURL(video.url);
      setVideo(null);
    }

    try {
      const [cover, audioBuffer] = await Promise.all([
        coverUrl ? loadImage(coverUrl) : Promise.resolve(null),
        fetch(previewUrl)
          .then((res) => {
            if (!res.ok) throw new Error("preview");
            return res.arrayBuffer();
          })
          .then((data) => audioCtx.decodeAudioData(data)),
      ]);

      const seconds = Math.min(MAX_SECONDS, audioBuffer.duration);
      const ctx = canvas.getContext("2d")!;
      drawFrame(ctx, { cover, title, artistName, host, progress: 0, level: 0 });

      // Audio graph: preview -> analyser (for the pulse) -> recorder only,
      // so making the video is silent on the artist's speakers.
      const source = audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      const dest = audioCtx.createMediaStreamDestination();
      source.connect(analyser);
      analyser.connect(dest);

      const stream = new MediaStream([
        ...canvas.captureStream(FPS).getVideoTracks(),
        ...dest.stream.getAudioTracks(),
      ]);
      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: 6_000_000,
        audioBitsPerSecond: 192_000,
      });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      const finished = new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
      });

      setMessage(`Recording your ${MAX_SECONDS}-second video…`);
      recorder.start(250);
      const startedAt = audioCtx.currentTime;
      source.start();

      const levels = new Uint8Array(analyser.frequencyBinCount);
      let raf = 0;
      const tick = () => {
        const elapsed = audioCtx.currentTime - startedAt;
        const p = Math.min(1, elapsed / seconds);
        analyser.getByteFrequencyData(levels);
        let sum = 0;
        for (let i = 0; i < 24; i++) sum += levels[i];
        drawFrame(ctx, { cover, title, artistName, host, progress: p, level: sum / (24 * 255) });
        setProgress(Math.round(p * 100));
        if (p < 1) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);

      await new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000 + 300));
      cancelAnimationFrame(raf);
      try {
        source.stop();
      } catch {}
      recorder.stop();
      await finished;
      stream.getTracks().forEach((t) => t.stop());

      const type = mimeType.split(";")[0];
      const ext = type === "video/mp4" ? "mp4" : "webm";
      const blob = new Blob(chunks, { type });
      const file = new File([blob], `${fileSlug(title)}-fyby-snippet.${ext}`, { type });
      setVideo({ url: URL.createObjectURL(blob), file });
      setStatus("done");
      setProgress(100);
      setMessage(
        ext === "webm"
          ? "Saved as a WebM video. TikTok takes it; for Instagram, make it in Safari or an up-to-date Chrome, which save MP4."
          : null
      );
    } catch (err) {
      console.error("Snippet video failed:", err);
      setStatus("error");
      setMessage("Couldn't make the video. Check your connection and try again.");
    } finally {
      audioCtx.close().catch(() => {});
    }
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
      setRemakeMessage("Done. Your snippet link and videos now use the new 30-second clip.");
      if (video) {
        URL.revokeObjectURL(video.url);
        setVideo(null);
        setStatus("idle");
      }
      router.refresh();
    } catch (err) {
      console.error("Remaking preview failed:", err);
      setRemaking("error");
      setRemakeMessage("Couldn't update the snippet. Refresh the page and try again.");
    }
  }

  async function shareVideo() {
    if (!video) return;
    const data = { files: [video.file], title: `${title} by ${artistName}`, text: caption };
    if (navigator.canShare?.(data)) {
      try {
        await navigator.share(data);
        return;
      } catch (err: any) {
        if (err?.name === "AbortError") return;
      }
    }
    const a = document.createElement("a");
    a.href = video.url;
    a.download = video.file.name;
    a.click();
  }

  const btn = "font-mono text-xs px-3 py-1.5 rounded border border-gold/40 text-gold hover:bg-gold/10 disabled:opacity-40";

  return (
    <div className="flex flex-col gap-3 border border-paper/15 rounded px-3 py-3 bg-paper/5">
      <div>
        <p className="font-mono text-xs text-paper/70">
          Share a 30-second snippet (it starts just before the hook). Fans hear the preview and can buy the full song on Fyby, so
          you never post the whole track.
        </p>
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

      <div className="flex flex-col gap-2">
        <p className="font-mono text-[11px] uppercase tracking-wider text-paper/50">1. Snippet link</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={shareLink} className={btn}>
            Share link
          </button>
          <button type="button" onClick={() => copy(link, "link")} className={btn}>
            {copied === "link" ? "Link copied!" : "Copy link"}
          </button>
          <button type="button" onClick={() => copy(caption, "caption")} className={btn}>
            {copied === "caption" ? "Caption copied!" : "Copy caption"}
          </button>
        </div>
        <p className="font-mono text-[11px] text-paper/40 break-all">{link}</p>
      </div>

      <div className="flex flex-col gap-2">
        <p className="font-mono text-[11px] uppercase tracking-wider text-paper/50">
          2. Video for Instagram, TikTok and Stories
        </p>
        {previewUrl ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={makeVideo} disabled={status === "making"} className={btn}>
                {status === "making" ? `Making video… ${progress}%` : video ? "Make it again" : `Make ${MAX_SECONDS}-second video`}
              </button>
              {video && (
                <>
                  <button
                    type="button"
                    onClick={shareVideo}
                    className="font-mono text-xs px-3 py-1.5 rounded bg-gold text-ink font-medium hover:opacity-90"
                  >
                    Share / save video
                  </button>
                  <a href={video.url} download={video.file.name} className="font-mono text-xs text-paper/60 hover:text-gold">
                    Download
                  </a>
                </>
              )}
            </div>
            {message && (
              <p className={`font-mono text-[11px] ${status === "error" ? "text-rust" : "text-paper/50"}`}>{message}</p>
            )}
            {video && (
              <video
                src={video.url}
                controls
                playsInline
                className="w-40 rounded border border-paper/15 bg-black"
              />
            )}
            <p className="font-mono text-[11px] text-paper/40">
              Post the video, then paste the caption (it has your snippet link). On Instagram, put
              the link in your bio or on a Story link sticker, since links in posts aren&apos;t
              clickable.
            </p>
          </>
        ) : (
          <p className="font-mono text-[11px] text-paper/50">
            This song doesn&apos;t have a preview clip yet. Tap Edit and use &quot;Replace song
            file&quot; with the same file to make one.
          </p>
        )}
        {/* Off-screen drawing surface for the video. */}
        {/* Kept rendered (not display:none) so every browser keeps feeding
            its frames to captureStream(). */}
        <canvas
          ref={canvasRef}
          width={WIDTH}
          height={HEIGHT}
          aria-hidden
          style={{ position: "fixed", left: -10000, top: 0, width: 1, height: 1, pointerEvents: "none" }}
        />
      </div>
    </div>
  );
}
