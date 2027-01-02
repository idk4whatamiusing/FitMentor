// Browser recording formats (webm/opus from Chrome/Android, mp4/aac from
// Safari) are rejected by llama.cpp's audio loader, while wav/mp3 work.
// Decode recorded blobs with WebAudio and re-encode as 16 kHz mono WAV PCM16
// before upload. Anything that cannot be decoded is returned unchanged and
// the ASR worker will reject it honestly downstream.

function resample(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.max(1, Math.floor(samples.length / ratio)));
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio;
    const base = Math.floor(pos);
    const frac = pos - base;
    const next = samples[Math.min(base + 1, samples.length - 1)] ?? 0;
    const current = samples[base] ?? 0;
    out[i] = current + (next - current) * frac;
  }
  return out;
}

/** Encode mono float samples as a WAV PCM16 blob at the given sample rate. */
export function encodeWavPcm16(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeString(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

/**
 * Convert a recorded audio blob to 16 kHz mono WAV when needed. WAV and MP3
 * pass through untouched (the ASR loader handles both); undecodable inputs
 * also pass through so the server can reject them explicitly.
 */
export async function convertAudioBlobToWav(blob: Blob): Promise<Blob> {
  const mime = (blob.type || "").split(";")[0].trim().toLowerCase();
  if (
    mime === "audio/wav" ||
    mime === "audio/x-wav" ||
    mime === "audio/mpeg" ||
    mime === "audio/mp3"
  ) {
    return blob;
  }
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return blob;

  const context = new AudioCtx({ sampleRate: 16000 });
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    let samples = decoded.getChannelData(0);
    if (decoded.numberOfChannels > 1) {
      const mixed = new Float32Array(samples.length);
      for (let channel = 1; channel < decoded.numberOfChannels; channel++) {
        const data = decoded.getChannelData(channel);
        for (let i = 0; i < mixed.length; i++) mixed[i] = (mixed[i] ?? 0) + (data[i] ?? 0);
      }
      const divisor = decoded.numberOfChannels;
      for (let i = 0; i < mixed.length; i++) mixed[i] = (mixed[i] ?? 0) / divisor;
      samples = mixed;
    }
    return encodeWavPcm16(resample(samples, decoded.sampleRate, 16000), 16000);
  } catch {
    return blob;
  } finally {
    void context.close();
  }
}
