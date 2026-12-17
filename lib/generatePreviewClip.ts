import { PREVIEW_SECONDS, previewStartFor } from "@/lib/findHook";

// The free preview fans hear before they buy, and what a "share a snippet"
// link plays: 30 seconds that start a few seconds before the song's hook
// (lib/findHook.ts finds it), so people hear a little verse and then the
// part they'll remember. Made in the browser at upload time; the full song
// never leaves the private bucket.
export async function generatePreviewClip(file: Blob): Promise<Blob> {
  const arrayBuffer = await file.arrayBuffer();
  const audioContext = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await audioContext.decodeAudioData(arrayBuffer);
  } finally {
    audioContext.close().catch(() => {});
  }

  const start = previewStartFor(decoded);
  const previewSeconds = Math.min(PREVIEW_SECONDS, decoded.duration - start);
  // 44.1 kHz is plenty for a preview and keeps a 96 kHz master's clip small.
  const sampleRate = Math.min(44100, decoded.sampleRate);
  const frameCount = Math.floor(previewSeconds * sampleRate);

  const offlineContext = new OfflineAudioContext(decoded.numberOfChannels, frameCount, sampleRate);

  const source = offlineContext.createBufferSource();
  source.buffer = decoded;
  // Short fade in (when starting mid-song, so it doesn't click) and a gentle
  // fade out at the end instead of a hard cut.
  const gain = offlineContext.createGain();
  const fadeIn = start > 0 ? 0.25 : 0;
  const fadeOut = Math.min(2, previewSeconds / 4);
  gain.gain.setValueAtTime(fadeIn ? 0 : 1, 0);
  if (fadeIn) gain.gain.linearRampToValueAtTime(1, fadeIn);
  gain.gain.setValueAtTime(1, previewSeconds - fadeOut);
  gain.gain.linearRampToValueAtTime(0, previewSeconds);
  source.connect(gain);
  gain.connect(offlineContext.destination);
  source.start(0, start, previewSeconds);

  const renderedBuffer = await offlineContext.startRendering();
  return encodeWAV(renderedBuffer);
}

function encodeWAV(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataLength = buffer.length * blockAlign;

  const arrayBuffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(arrayBuffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let channel = 0; channel < numChannels; channel++) {
      const sample = Math.max(-1, Math.min(1, buffer.getChannelData(channel)[i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], { type: "audio/wav" });
}
