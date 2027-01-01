import type { SoundCueEvent } from "../shared/contracts";

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = i + 1 < bytes.length ? (bytes[i + 1] ?? 0) : 0;
    const b2 = i + 2 < bytes.length ? (bytes[i + 2] ?? 0) : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triplet >> 18) & 63];
    out += BASE64_ALPHABET[(triplet >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(triplet >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? BASE64_ALPHABET[triplet & 63] : "=";
  }
  return out;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/** Synthesize a short, gentle two-tone chime as PCM WAV base64 (zero external assets). */
export function buildChimeWavBase64(kind: SoundCueEvent["kind"]): string {
  const sampleRate = 16_000;
  const durationSec = 0.24;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataBytes, true);

  const [freqA, freqB] =
    kind === "permission"
      ? [587.33, 880.0] // D5 -> A5 crisp attention chime
      : kind === "alert"
        ? [523.25, 392.0] // C5 -> G4 gentle alert
        : [523.25, 659.25]; // C5 -> E5 soft completion

  const midSample = Math.floor(numSamples * 0.45);
  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const freq = i < midSample ? freqA : freqB;
    const envIn = Math.min(1, i / 220);
    const envOut = Math.min(1, (numSamples - i) / 900);
    const sample = Math.sin(2 * Math.PI * freq * t) * 0.16 * envIn * envOut;
    view.setInt16(44 + i * 2, Math.max(-32767, Math.min(32767, Math.round(sample * 32767))), true);
  }

  return encodeBase64(new Uint8Array(buffer));
}

const cachedChimes: Partial<Record<SoundCueEvent["kind"], string>> = {};

export function getChimeWavBase64(kind: SoundCueEvent["kind"]): string {
  const existing = cachedChimes[kind];
  if (existing) return existing;
  const created = buildChimeWavBase64(kind);
  cachedChimes[kind] = created;
  return created;
}
