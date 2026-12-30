import { IntegrationError } from "../resilience.js";
import type { AllowedVideoMimeType } from "./types.js";

const mp4Brands = new Set([
  "isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9",
  "mp41", "mp42", "avc1", "dash", "M4V ", "MSNV",
]);

export const MAX_VIDEO_BYTES = 250 * 1024 * 1024;
export const VIDEO_HEADER_BYTES = 64 * 1024;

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

function ebmlSize(data: Buffer, offset: number, end: number): { size: number; next: number } | undefined {
  const first = data[offset] ?? 0;
  if (first === 0) return;
  let width = 1;
  let marker = 0x80;
  while ((first & marker) === 0) {
    marker >>= 1;
    width++;
  }
  const next = offset + width;
  if (next > end) return;
  let size = BigInt(first & (marker - 1));
  for (let i = offset + 1; i < next; i++) size = (size << 8n) | BigInt(data[i]!);
  if (size === (1n << BigInt(7 * width)) - 1n || size > BigInt(end - next)) return;
  return { size: Number(size), next };
}

function isWebmHeader(data: Buffer): boolean {
  if (data.length < 5 || data.readUInt32BE(0) !== 0x1a45dfa3) return false;
  const header = ebmlSize(data, 4, data.length);
  if (!header) return false;
  const end = header.next + header.size;
  let docType: string | undefined;
  for (let offset = header.next; offset < end;) {
    const first = data[offset]!;
    if (first < 0x10) return false;
    const width = first >= 0x80 ? 1 : first >= 0x40 ? 2 : first >= 0x20 ? 3 : 4;
    if (offset + width >= end) return false;
    const id = data.readUIntBE(offset, width);
    const element = ebmlSize(data, offset + width, end);
    if (!element) return false;
    offset = element.next + element.size;
    if (id === 0x4282) {
      if (docType !== undefined || element.size !== 4) return false;
      docType = data.toString("latin1", element.next, offset);
    }
  }
  return docType === "webm";
}

export function validateVideoMagicBytes(bytes: Uint8Array, declaredMimeType: string): void {
  assertAllowedVideoMimeType(declaredMimeType);
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (declaredMimeType === "video/webm") {
    if (isWebmHeader(data)) return;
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
