import { execFile } from "child_process";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { promisify } from "util";
import ffmpegPath from "ffmpeg-static";
import { ImageResponse } from "next/og";

const run = promisify(execFile);

// Draws a song's 30-second vertical video: the cover art with the Fyby logo
// on it, artist and title, "Get it on Fyby", and sound bars that move with
// the music, over the song's preview clip. H.264 + AAC MP4, 1080x1920, which
// Instagram, TikTok, YouTube Shorts and Facebook all take.

export const VIDEO_SECONDS = 30;
const W = 1080;
const H = 1920;
const COVER = 860;
const COVER_X = (W - COVER) / 2;
const COVER_Y = 400;

// ffmpeg filters, one step per line, joined at run time. (Written as template
// strings, the production build's minifier dropped part of one.)
const BACK_FILTER = [
  ["[0:v]format=rgb24", "split[a][b]"],
  // The cover, blurred and darkened to fill the frame...
  [
    "[a]scale=270:480:force_original_aspect_ratio=increase",
    "crop=270:480",
    "boxblur=14:3",
    ["scale=", W, ":", H].join(""),
    "eq=brightness=-0.1:saturation=1.1",
    "drawbox=c=black@0.35:t=fill[bg]",
  ],
  // ...and sharp on top.
  [
    ["[b]scale=", COVER, ":", COVER, ":force_original_aspect_ratio=increase:flags=lanczos"].join(""),
    ["crop=", COVER, ":", COVER, "[fg]"].join(""),
  ],
  [["[bg][fg]overlay=", COVER_X, ":", COVER_Y].join("")],
]
  .map((chain) => chain.join(","))
  .join(";");

const VIDEO_FILTER = [
  // The clip, with a short fade in and out (the fade out is a fade in, reversed).
  [
    "[1:a]aformat=channel_layouts=stereo:sample_rates=44100",
    "apad=whole_dur=2",
    "afade=t=in:d=0.3",
    "areverse",
    "afade=t=in:d=1.2",
    "areverse",
    "asplit[out][viz]",
  ],
  // Gold sound bars.
  [
    "[viz]aformat=channel_layouts=mono",
    "volume=5",
    "showfreqs=s=45x110:rate=25:mode=bar:ascale=cbrt:fscale=log:win_size=2048:averaging=3:colors=0xE9BE62",
    "scale=900:110:flags=neighbor",
    "drawgrid=w=20:h=110:t=6:c=black@1",
    "format=rgba",
    "colorkey=0x000000:0.15:0[bars]",
  ],
  ["[0:v][bars]overlay=90:1770:shortest=1", "format=yuv420p[v]"],
]
  .map((chain) => chain.join(","))
  .join(";");

export type SongVideoText = {
  title: string;
  artistName: string;
  albumTitle: string | null;
  isPreorder: boolean;
};

// The format is worked out from the file's own first bytes and forced on
// ffmpeg, so an uploaded file can't pose as a playlist that reads other files.
function imageDemuxer(b: Buffer): string | null {
  if (b.length > 12 && b.readUInt32BE(0) === 0x89504e47) return "png_pipe";
  if (b[0] === 0xff && b[1] === 0xd8) return "jpeg_pipe";
  if (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "webp_pipe";
  return null;
}

function audioDemuxer(b: Buffer): string | null {
  if (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WAVE") return "wav";
  if (b.toString("ascii", 0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return "mp3";
  if (b.toString("ascii", 4, 8) === "ftyp") return "mov";
  if (b.toString("ascii", 0, 4) === "fLaC") return "flac";
  if (b.toString("ascii", 0, 4) === "OggS") return "ogg";
  return null;
}

const FONT_DIR = path.join(process.cwd(), "lib/songVideo/fonts");
let fonts: Promise<Buffer[]> | null = null;
function loadFonts() {
  fonts ??= Promise.all(
    [
      "unbounded-latin-800-normal.woff",
      "fraunces-latin-700-italic.woff",
      "inter-latin-500-normal.woff",
      "inter-latin-700-normal.woff",
    ].map((f) => readFile(path.join(FONT_DIR, f)))
  );
  return fonts;
}

// Everything except the cover and the sound bars, on a see-through layer.
async function drawOverlay({ title, artistName, albumTitle, isPreorder }: SongVideoText, hasCover: boolean): Promise<Buffer> {
  const [unbounded, fraunces, inter500, inter700] = await loadFonts();
  const titleSize = title.length <= 16 ? 92 : title.length <= 24 ? 74 : title.length <= 34 ? 70 : 60;
  const clamp = (lines: number) => ({ display: "block", lineClamp: lines, textAlign: "center" }) as const;

  const record = (size: number) => (
    <svg width={size} height={size} viewBox="0 0 120 120" fill="none">
      <circle cx="60" cy="60" r="58" fill="#14121A" stroke="#E8E1D3" strokeOpacity="0.35" strokeWidth="3" />
      <circle cx="60" cy="60" r="47" stroke="#F6F1E7" strokeOpacity="0.18" strokeWidth="2" />
      <circle cx="60" cy="60" r="37" stroke="#F6F1E7" strokeOpacity="0.18" strokeWidth="2" />
      <path d="M 24 38 A 44 44 0 0 1 46 18" stroke="#F6F1E7" strokeOpacity="0.55" strokeWidth="4" strokeLinecap="round" />
      <circle cx="60" cy="60" r="24" fill="#FF5A36" />
      <path d="M 54 49 L 70 60 L 54 71 Z" fill="#14121A" />
    </svg>
  );

  const image = new ImageResponse(
    (
      <div style={{ width: W, height: H, display: "flex", position: "relative", fontFamily: "Inter", color: "#F6F1E7" }}>
        <div
          style={{
            position: "absolute", top: 150, left: 70, width: W - 140, height: 220,
            display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
          }}
        >
          <div style={{ display: "flex", fontSize: 38, fontWeight: 700, letterSpacing: 8, color: "#E9BE62" }}>
            {isPreorder ? "PRE-ORDER NOW" : "NEW MUSIC"}
          </div>
          <div style={{ display: "flex", width: 180, height: 3, background: "#E9BE62", marginTop: 20, marginBottom: 22 }} />
          <div style={{ ...clamp(1), fontFamily: "Fraunces", fontSize: artistName.length <= 22 ? 78 : 54, lineHeight: 1.15 }}>
            {artistName}
          </div>
        </div>

        {!hasCover && (
          <div
            style={{
              position: "absolute", top: COVER_Y, left: COVER_X, width: COVER, height: COVER, borderRadius: 28,
              display: "flex", alignItems: "center", justifyContent: "center", background: "#2A2136",
            }}
          >
            {record(480)}
          </div>
        )}
        <div
          style={{
            position: "absolute", top: COVER_Y + COVER - 136, right: COVER_X + 22, height: 114, paddingLeft: 16, paddingRight: 32,
            display: "flex", alignItems: "center", borderRadius: 57, background: "#0D0B12",
          }}
        >
          {record(84)}
          <div style={{ display: "flex", marginLeft: 14, marginBottom: 10, fontFamily: "Unbounded", fontSize: 54, letterSpacing: -2, color: "#FF5A36" }}>
            fyby
          </div>
        </div>

        <div
          style={{
            position: "absolute", top: COVER_Y + COVER + 24, left: 60, width: W - 120, height: 480,
            display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-start",
          }}
        >
          <div style={{ ...clamp(2), fontFamily: "Fraunces", fontSize: titleSize, lineHeight: 1.12, color: "#E9BE62" }}>{title}</div>
          {albumTitle && <div style={{ ...clamp(1), fontSize: 38, fontWeight: 500, marginTop: 14 }}>{`from ${albumTitle}`}</div>}
          <div
            style={{
              display: "flex", marginTop: 30, height: 96, paddingLeft: 56, paddingRight: 56, alignItems: "center",
              borderRadius: 48, background: "#FF5A36", color: "#FFFFFF", fontSize: 42, fontWeight: 700,
            }}
          >
            {isPreorder ? "Pre-order on Fyby" : "Buy it on Fyby"}
          </div>
          <div style={{ display: "flex", marginTop: 22, fontSize: 42, fontWeight: 700 }}>getfyby.com</div>
        </div>
      </div>
    ),
    {
      width: W,
      height: H,
      fonts: [
        { name: "Unbounded", data: unbounded, weight: 800, style: "normal" },
        { name: "Fraunces", data: fraunces, weight: 700, style: "normal" },
        { name: "Inter", data: inter500, weight: 500, style: "normal" },
        { name: "Inter", data: inter700, weight: 700, style: "normal" },
      ],
    }
  );
  return Buffer.from(await image.arrayBuffer());
}

async function ffmpeg(args: string[]) {
  if (!ffmpegPath) throw new Error("ffmpeg isn't available");
  await run(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args], {
    timeout: 50_000,
    maxBuffer: 4 * 1024 * 1024,
  });
}

// cover: the artwork file, or null for none. An unreadable one (HEIC, SVG...)
// falls back to the Fyby record.
export async function renderSongVideo(text: SongVideoText, audio: Buffer, cover: Buffer | null): Promise<Buffer> {
  const audioFormat = audioDemuxer(audio);
  if (!audioFormat) throw new Error("The preview clip isn't an audio format we can read");

  const dir = await mkdtemp(path.join(tmpdir(), "song-video-"));
  const file = (name: string) => path.join(dir, name);
  try {
    await writeFile(file("audio"), audio);

    // 1. The still background: the cover blurred and darkened to fill the
    //    frame, with the sharp cover on top.
    let hasCover = false;
    const coverFormat = cover ? imageDemuxer(cover) : null;
    if (cover && coverFormat) {
      await writeFile(file("cover"), cover);
      try {
        await ffmpeg([
          "-f", coverFormat, "-i", file("cover"),
          "-filter_complex",
          BACK_FILTER,
          "-frames:v", "1", "-f", "image2", "-c:v", "png", file("back.png"),
        ]);
        hasCover = true;
      } catch (err: any) {
        console.error("[song video] cover couldn't be read, using the Fyby record:", String(err?.stderr || err?.message).slice(0, 300));
      }
    }
    if (!hasCover) {
      await ffmpeg(["-f", "lavfi", "-i", `color=c=0x16121A:s=${W}x${H}`, "-frames:v", "1", "-f", "image2", "-c:v", "png", file("back.png")]);
    }

    // 2. Lay the text and logo over it: one finished still.
    await writeFile(file("overlay.png"), await drawOverlay(text, hasCover));
    await ffmpeg([
      "-i", file("back.png"), "-i", file("overlay.png"),
      "-filter_complex", "[0:v][1:v]overlay=0:0,format=rgb24",
      "-frames:v", "1", "-f", "image2", "-c:v", "png", file("still.png"),
    ]);

    // 3. The video: the still, sound bars along the bottom, and the clip with
    //    a short fade at each end.
    await ffmpeg([
      "-loop", "1", "-framerate", "25", "-f", "png_pipe", "-i", file("still.png"),
      "-t", String(VIDEO_SECONDS), "-f", audioFormat, "-i", file("audio"),
      "-filter_complex",
      VIDEO_FILTER,
      "-map", "[v]", "-map", "[out]",
      "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-crf", "23", "-profile:v", "high", "-r", "25", "-g", "50",
      "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-shortest", "-f", "mp4", file("out.mp4"),
    ]);
    return await readFile(file("out.mp4"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
