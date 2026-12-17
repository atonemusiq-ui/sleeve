// Finds where a song's hook (chorus) starts, so the free preview clip plays
// the part people remember instead of the first seconds of the intro.
//
// Runs in the browser at upload time (lib/generatePreviewClip.ts), on the
// decoded song. No outside service, nothing uploaded.
//
// How it works:
//   1. Mix to mono, drop to ~11 kHz, and cut the song into half-second frames.
//   2. For each frame, measure loudness and a 12-note "chroma" profile (how
//      much of each musical note C, C#, D... is sounding). Chroma follows the
//      chords and melody, so two passes through the same chorus look alike
//      even if the vocals or drums change a little.
//   3. For every 8-second stretch, ask: how strongly does this stretch repeat
//      somewhere else in the song? Choruses repeat; verses repeat less
//      exactly; intros, bridges and solos usually don't repeat at all.
//   4. Score = repetition + loudness (a chorus is usually the fullest part).
//   5. Take the best-scoring stretch, then move back to the FIRST time that
//      same section plays (the first chorus), and nudge the start onto the
//      nearest big lift in energy, where a chorus usually kicks in.
//
// It's a best guess. If the song is short, or nothing clearly repeats, it
// returns null and the caller falls back to a sensible default.

export const PREVIEW_SECONDS = 30;
// Seconds of the verse played before the hook comes in.
export const HOOK_LEAD_IN_SECONDS = 4;
// File-name ending for previews made this way, so the admin "Update all
// snippets" tool (app/admin/snippets) can tell which songs still have an
// old 15-second intro clip.
export const HOOK_PREVIEW_SUFFIX = "-preview-hook.wav";

const ANALYSIS_RATE = 11025;
const HOP_SECONDS = 0.5;
const FFT_SIZE = 4096; // ~0.37 s at 11 kHz
const SEGMENT_SECONDS = 8;

export function findHookStart(buffer: AudioBuffer): number | null {
  const duration = buffer.duration;
  if (!isFinite(duration) || duration < PREVIEW_SECONDS + 10) return null;

  const { samples, rate } = monoDownsampled(buffer);
  const hop = Math.round(HOP_SECONDS * rate);
  const frameCount = Math.floor((samples.length - FFT_SIZE) / hop);
  if (frameCount < 40) return null;

  // --- Per-frame loudness and chroma ---
  const rms = new Float32Array(frameCount);
  const chroma: Float32Array[] = [];
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const hann = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1));

  // Which note each FFT bin belongs to (80 Hz – 2.5 kHz: bass, chords, voice).
  const binNote = new Int8Array(FFT_SIZE / 2).fill(-1);
  for (let b = 1; b < FFT_SIZE / 2; b++) {
    const freq = (b * rate) / FFT_SIZE;
    if (freq < 80 || freq > 2500) continue;
    const midi = 69 + 12 * Math.log2(freq / 440);
    binNote[b] = ((Math.round(midi) % 12) + 12) % 12;
  }

  for (let f = 0; f < frameCount; f++) {
    const start = f * hop;
    let sumSq = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const s = samples[start + i];
      sumSq += s * s;
      re[i] = s * hann[i];
      im[i] = 0;
    }
    rms[f] = Math.sqrt(sumSq / FFT_SIZE);
    fft(re, im);
    const c = new Float32Array(12);
    for (let b = 1; b < FFT_SIZE / 2; b++) {
      const note = binNote[b];
      if (note < 0) continue;
      c[note] += Math.sqrt(re[b] * re[b] + im[b] * im[b]);
    }
    // Remove the average and normalize, so "same key" alone doesn't look
    // like a repeat; only the actual chord/melody shape does.
    let mean = 0;
    for (let k = 0; k < 12; k++) mean += c[k];
    mean /= 12;
    let norm = 0;
    for (let k = 0; k < 12; k++) {
      c[k] -= mean;
      norm += c[k] * c[k];
    }
    norm = Math.sqrt(norm) || 1;
    for (let k = 0; k < 12; k++) c[k] /= norm;
    chroma.push(c);
  }

  // --- Frame-to-frame similarity ---
  const N = frameCount;
  const sim = new Float32Array(N * N);
  for (let a = 0; a < N; a++) {
    for (let b = a; b < N; b++) {
      let d = 0;
      const ca = chroma[a];
      const cb = chroma[b];
      for (let k = 0; k < 12; k++) d += ca[k] * cb[k];
      sim[a * N + b] = d;
      sim[b * N + a] = d;
    }
  }

  const S = Math.round(SEGMENT_SECONDS / HOP_SECONDS);
  const segSim = (i: number, j: number) => {
    let total = 0;
    for (let m = 0; m < S; m++) total += sim[(i + m) * N + (j + m)];
    return total / S;
  };

  // Candidate hook starts: not in the first few seconds of the intro, and
  // early enough that the whole preview still fits in the song.
  const firstCandidate = Math.round(6 / HOP_SECONDS);
  const lastStartSec = duration - (PREVIEW_SECONDS - HOOK_LEAD_IN_SECONDS);
  const lastCandidate = Math.min(N - S - 1, Math.floor(lastStartSec / HOP_SECONDS));
  if (lastCandidate <= firstCandidate) return null;

  const loudest = rms.reduce((m, v) => Math.max(m, v), 0) || 1;
  const repeat = new Float32Array(N);
  const energy = new Float32Array(N);
  const bestMatch = new Int32Array(N).fill(-1);

  for (let i = firstCandidate; i <= lastCandidate; i++) {
    // Every other place in the song this stretch could repeat (not overlapping itself).
    const matches: { j: number; s: number }[] = [];
    for (let j = 0; j + S < N; j++) {
      if (Math.abs(j - i) < S) continue;
      matches.push({ j, s: segSim(i, j) });
    }
    matches.sort((x, y) => y.s - x.s);
    // Top three non-overlapping repeats (a chorus usually comes back 3+ times,
    // a verse usually only twice, which helps tell them apart).
    const picked: { j: number; s: number }[] = [];
    for (const m of matches) {
      if (picked.every((p) => Math.abs(p.j - m.j) >= S)) picked.push(m);
      if (picked.length === 3) break;
    }
    repeat[i] = picked.length ? picked.reduce((t, p) => t + p.s, 0) / picked.length : 0;
    bestMatch[i] = picked.length ? picked[0].j : -1;

    let e = 0;
    for (let m = 0; m < S; m++) e += rms[i + m];
    energy[i] = e / S / loudest;
  }

  const range = (arr: Float32Array) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = firstCandidate; i <= lastCandidate; i++) {
      lo = Math.min(lo, arr[i]);
      hi = Math.max(hi, arr[i]);
    }
    return { lo, span: hi - lo || 1 };
  };
  const rr = range(repeat);
  const er = range(energy);
  const score = new Float32Array(N);
  let best = firstCandidate;
  for (let i = firstCandidate; i <= lastCandidate; i++) {
    score[i] = 0.6 * ((repeat[i] - rr.lo) / rr.span) + 0.4 * ((energy[i] - er.lo) / er.span);
    if (score[i] > score[best]) best = i;
  }

  // Nothing clearly repeats (spoken word, ambient, one long build): give up
  // and let the caller use its default.
  if (repeat[best] < 0.35) return null;

  // Move back to the first time this same section plays.
  let hook = best;
  for (let i = firstCandidate; i < best; i++) {
    if (score[i] >= 0.8 * score[best] && segSim(i, best) >= 0.85 * repeat[best]) {
      hook = i;
      break;
    }
  }

  // Walk back to where this repeated section actually begins: keep stepping
  // back while the stretch still matches its repeat (shifted by the same
  // amount). Where the match breaks is the section's first downbeat.
  const match = bestMatch[hook];
  if (match >= 0) {
    const target = 0.85 * repeat[hook];
    const maxBack = Math.round(30 / HOP_SECONDS);
    let i = hook;
    while (i - 1 >= firstCandidate && hook - (i - 1) <= maxBack) {
      const j = match - (hook - (i - 1));
      if (j < 0 || Math.abs(j - (i - 1)) < S) break;
      if (segSim(i - 1, j) < target) break;
      i--;
    }
    hook = i;
  }

  // Snap onto the biggest jump in loudness within ±2 s: where the chorus kicks in.
  const window = Math.round(2 / HOP_SECONDS);
  let snap = hook;
  let bestLift = -Infinity;
  for (let i = Math.max(firstCandidate, hook - window); i <= Math.min(lastCandidate, hook + window); i++) {
    const before = (rms[i - 1] + rms[i - 2]) / 2;
    const after = (rms[i] + rms[i + 1]) / 2;
    const lift = after - before;
    if (lift > bestLift) {
      bestLift = lift;
      snap = i;
    }
  }

  return snap * HOP_SECONDS + FFT_SIZE / 2 / rate;
}

// Where the preview should start: a few seconds of verse, then the hook.
export function previewStartFor(buffer: AudioBuffer): number {
  const duration = buffer.duration;
  if (duration <= PREVIEW_SECONDS) return 0;
  let hook: number | null = null;
  try {
    hook = findHookStart(buffer);
  } catch (err) {
    console.error("Hook detection failed:", err);
  }
  // No clear hook: skip most intros by starting about a fifth of the way in.
  const start = hook !== null ? hook - HOOK_LEAD_IN_SECONDS : Math.min(30, duration * 0.2);
  return Math.max(0, Math.min(start, duration - PREVIEW_SECONDS));
}

function monoDownsampled(buffer: AudioBuffer): { samples: Float32Array; rate: number } {
  const factor = Math.max(1, Math.round(buffer.sampleRate / ANALYSIS_RATE));
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const length = Math.floor(buffer.length / factor);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    let total = 0;
    const base = i * factor;
    for (const ch of channels) {
      for (let k = 0; k < factor; k++) total += ch[base + k];
    }
    out[i] = total / (factor * channels.length);
  }
  return { samples: out, rate: buffer.sampleRate / factor };
}

// In-place radix-2 FFT.
function fft(re: Float32Array, im: Float32Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tRe = re[b] * curRe - im[b] * curIm;
        const tIm = re[b] * curIm + im[b] * curRe;
        re[b] = re[a] - tRe;
        im[b] = im[a] - tIm;
        re[a] += tRe;
        im[a] += tIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}
