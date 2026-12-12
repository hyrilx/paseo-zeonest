// Binary envelope for Paseo `defineSubscription` (`Uint8Array`) mirror frames.
// Zero Node/DOM dependencies so both server and client share the exact framing.

export const MIRROR_FRAME_META = 0x01;
export const MIRROR_FRAME_H264_CONFIG = 0x02;
export const MIRROR_FRAME_H264_DATA = 0x03;
export const MIRROR_FRAME_PNG = 0x04;

export interface MirrorMetaPayload {
  kind: "meta" | "status" | "error";
  engine?: "scrcpy" | "screencap";
  codec?: "h264" | "png";
  width?: number;
  height?: number;
  deviceName?: string;
  scrcpyVersion?: string;
  fps?: number;
  message?: string;
  warning?: string;
}

export type DecodedMirrorFrame =
  | { type: "meta"; meta: MirrorMetaPayload }
  | { type: "h264-config"; width: number; height: number; payload: Uint8Array }
  | { type: "h264-data"; keyFrame: boolean; ptsMs: number; payload: Uint8Array }
  | { type: "png"; width: number; height: number; payload: Uint8Array };

// Pure UTF-8 encode/decode without requiring TextEncoder/TextDecoder globals in shared typecheck.
export function utf8Encode(str: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const low = str.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

export function utf8Decode(bytes: Uint8Array): string {
  const parts: string[] = [];
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i] ?? 0;
    if (b0 < 0x80) {
      parts.push(String.fromCharCode(b0));
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const b1 = bytes[i + 1] ?? 0;
      parts.push(String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f)));
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      parts.push(String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)));
      i += 3;
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      const b3 = bytes[i + 3] ?? 0;
      const cp = (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) - 0x10000;
      parts.push(String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)));
      i += 4;
    } else {
      parts.push("\uFFFD");
      i += 1;
    }
  }
  return parts.join("");
}

export function encodeMirrorMeta(meta: MirrorMetaPayload): Uint8Array {
  const jsonBytes = utf8Encode(JSON.stringify(meta));
  const out = new Uint8Array(1 + jsonBytes.length);
  out[0] = MIRROR_FRAME_META;
  out.set(jsonBytes, 1);
  return out;
}

export function encodeH264Config(width: number, height: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = MIRROR_FRAME_H264_CONFIG;
  const w = Math.max(0, Math.min(65535, Math.round(width)));
  const h = Math.max(0, Math.min(65535, Math.round(height)));
  out[1] = (w >> 8) & 0xff;
  out[2] = w & 0xff;
  out[3] = (h >> 8) & 0xff;
  out[4] = h & 0xff;
  out.set(payload, 5);
  return out;
}

export function encodeH264Data(keyFrame: boolean, ptsMs: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(6 + payload.length);
  out[0] = MIRROR_FRAME_H264_DATA;
  out[1] = keyFrame ? 0x01 : 0x00;
  const ts = Math.max(0, Math.floor(ptsMs)) >>> 0;
  out[2] = (ts >>> 24) & 0xff;
  out[3] = (ts >>> 16) & 0xff;
  out[4] = (ts >>> 8) & 0xff;
  out[5] = ts & 0xff;
  out.set(payload, 6);
  return out;
}

export function encodePngFrame(width: number, height: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = MIRROR_FRAME_PNG;
  const w = Math.max(0, Math.min(65535, Math.round(width)));
  const h = Math.max(0, Math.min(65535, Math.round(height)));
  out[1] = (w >> 8) & 0xff;
  out[2] = w & 0xff;
  out[3] = (h >> 8) & 0xff;
  out[4] = h & 0xff;
  out.set(payload, 5);
  return out;
}

export function decodeMirrorEnvelope(frame: Uint8Array): DecodedMirrorFrame | null {
  if (frame.length < 2) return null;
  const tag = frame[0];
  if (tag === MIRROR_FRAME_META) {
    try {
      const meta = JSON.parse(utf8Decode(frame.subarray(1))) as MirrorMetaPayload;
      return { type: "meta", meta };
    } catch {
      return null;
    }
  }
  if (tag === MIRROR_FRAME_H264_CONFIG) {
    if (frame.length < 5) return null;
    const width = ((frame[1] ?? 0) << 8) | (frame[2] ?? 0);
    const height = ((frame[3] ?? 0) << 8) | (frame[4] ?? 0);
    return { type: "h264-config", width, height, payload: frame.subarray(5) };
  }
  if (tag === MIRROR_FRAME_H264_DATA) {
    if (frame.length < 6) return null;
    const keyFrame = ((frame[1] ?? 0) & 0x01) !== 0;
    const ptsMs =
      (((frame[2] ?? 0) << 24) |
        ((frame[3] ?? 0) << 16) |
        ((frame[4] ?? 0) << 8) |
        (frame[5] ?? 0)) >>>
      0;
    return { type: "h264-data", keyFrame, ptsMs, payload: frame.subarray(6) };
  }
  if (tag === MIRROR_FRAME_PNG) {
    if (frame.length < 5) return null;
    const width = ((frame[1] ?? 0) << 8) | (frame[2] ?? 0);
    const height = ((frame[3] ?? 0) << 8) | (frame[4] ?? 0);
    return { type: "png", width, height, payload: frame.subarray(5) };
  }
  return null;
}

/**
 * Inspect Annex-B H.264 bytes for an SPS NAL unit (type 7) and build the RFC 6381 codec string
 * (`avc1.PPCCLL`) required by WebCodecs `VideoDecoder.configure`.
 */
export function extractAvcCodecString(annexB: Uint8Array): string {
  for (let i = 0; i + 6 < annexB.length; i += 1) {
    let startLen = 0;
    if (annexB[i] === 0 && annexB[i + 1] === 0 && annexB[i + 2] === 1) {
      startLen = 3;
    } else if (annexB[i] === 0 && annexB[i + 1] === 0 && annexB[i + 2] === 0 && annexB[i + 3] === 1) {
      startLen = 4;
    }
    if (startLen === 0) continue;
    const nalIdx = i + startLen;
    if (nalIdx + 3 >= annexB.length) break;
    const nalType = (annexB[nalIdx] ?? 0) & 0x1f;
    if (nalType === 7) {
      const hex = (v: number) => v.toString(16).padStart(2, "0").toUpperCase();
      return `avc1.${hex(annexB[nalIdx + 1] ?? 0x42)}${hex(annexB[nalIdx + 2] ?? 0xe0)}${hex(annexB[nalIdx + 3] ?? 0x1e)}`;
    }
  }
  return "avc1.42E01E";
}

/** Parse PNG IHDR width and height from raw PNG bytes if valid. */
export function readPngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return null;
  }
  const width =
    (((bytes[16] ?? 0) << 24) |
      ((bytes[17] ?? 0) << 16) |
      ((bytes[18] ?? 0) << 8) |
      (bytes[19] ?? 0)) >>>
    0;
  const height =
    (((bytes[20] ?? 0) << 24) |
      ((bytes[21] ?? 0) << 16) |
      ((bytes[22] ?? 0) << 8) |
      (bytes[23] ?? 0)) >>>
    0;
  if (width === 0 || height === 0 || width > 16384 || height > 16384) return null;
  return { width, height };
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = has2 ? (bytes[i + 2] ?? 0) : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    chunks.push(
      B64_CHARS[(triplet >> 18) & 0x3f] ?? "A",
      B64_CHARS[(triplet >> 12) & 0x3f] ?? "A",
      has1 ? (B64_CHARS[(triplet >> 6) & 0x3f] ?? "A") : "=",
      has2 ? (B64_CHARS[triplet & 0x3f] ?? "A") : "=",
    );
  }
  return chunks.join("");
}

export const ANDROID_KEYCODES = {
  HOME: 3,
  BACK: 4,
  DPAD_UP: 19,
  DPAD_DOWN: 20,
  DPAD_LEFT: 21,
  DPAD_RIGHT: 22,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  POWER: 26,
  TAB: 61,
  SPACE: 62,
  ENTER: 66,
  DEL: 67,
  ESCAPE: 111,
  FORWARD_DEL: 112,
  APP_SWITCH: 187,
  WAKEUP: 224,
} as const;
