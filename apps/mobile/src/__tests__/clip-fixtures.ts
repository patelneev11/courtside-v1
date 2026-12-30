import type { ClipReader } from "../screens/clip-inspect";

const u32 = (value: number) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const box = (type: string, body: number[]) => [...u32(body.length + 8), ...[...type].map((c) => c.charCodeAt(0)), ...body];

/** The smallest MP4 that states a duration. */
export const mp4 = (durationMs: number) => new Uint8Array([
  ...box("ftyp", [105, 115, 111, 109, 0, 0, 0, 0]),
  ...box("moov", box("mvhd", [...u32(0), ...u32(0), ...u32(0), ...u32(1000), ...u32(durationMs), ...u32(0), ...u32(0)])),
]);

export const reader = (bytes: Uint8Array): ClipReader => async (offset, length) => bytes.slice(offset, offset + length);
