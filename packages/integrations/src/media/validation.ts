import { IntegrationError } from "../resilience.js";
import type { AllowedVideoMimeType } from "./types.js";

const mp4Brands = new Set([
  "isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9",
  "mp41", "mp42", "avc1", "dash", "M4V ", "MSNV",
]);

export const MAX_VIDEO_BYTES = 250 * 1024 * 1024;

export function assertAllowedVideoMimeType(type: string): asserts type is AllowedVideoMimeType {
  if (type !== "video/mp4" && type !== "video/quicktime" && type !== "video/webm") {
    throw invalidVideoFormat();
  }
}

function invalidVideoFormat(): IntegrationError {
  return new IntegrationError({
    code: "invalid_video_format", provider: "media", userMessage: "The file is not a supported video format.",
  });
}

export function validateVideoMagicBytes(bytes: Uint8Array, declaredMimeType: string): void {
  assertAllowedVideoMimeType(declaredMimeType);
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (declaredMimeType === "video/webm") {
    if (data.length >= 4 && data.readUInt32BE(0) === 0x1a45dfa3) return;
    throw invalidVideoFormat();
  }

  if (data.length >= 16 && data.toString("latin1", 4, 8) === "ftyp") {
    const extended = data.readUInt32BE(0) === 1;
    const headerSize = extended ? 16 : 8;
    if (data.length >= headerSize + 8) {
      const boxSize = extended ? Number(data.readBigUInt64BE(8)) : data.readUInt32BE(0);
      if (boxSize >= headerSize + 8 && boxSize <= data.length && boxSize % 4 === 0) {
        const majorBrand = data.toString("latin1", headerSize, headerSize + 4);
        if (majorBrand === "qt  ") {
          if (declaredMimeType === "video/quicktime") return;
        } else if (declaredMimeType === "video/mp4") {
          if (mp4Brands.has(majorBrand)) return;
          for (let offset = headerSize + 8; offset < boxSize; offset += 4) {
            if (mp4Brands.has(data.toString("latin1", offset, offset + 4))) return;
          }
        }
      }
    }
  }
  throw invalidVideoFormat();
}

export function validateVideoSize(sizeBytes: number, maxBytes = MAX_VIDEO_BYTES): void {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    throw new IntegrationError({
      code: "invalid_video_size", provider: "media", userMessage: "The video must have a valid, nonzero size.",
    });
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || sizeBytes > maxBytes) {
    throw new IntegrationError({
      code: "video_too_large", provider: "media", userMessage: "The video exceeds the upload size limit.",
    });
  }
}

export function assertSafeStorageKey(key: string): void {
  if (/[\\\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(key) || key.split("/").some(
    (part) => part === "" || part === "." || part === "..",
  )) {
    throw new IntegrationError({
      code: "invalid_storage_key", provider: "media", userMessage: "The video storage key is invalid.",
    });
  }
}
