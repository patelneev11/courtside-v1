import type { ClipReader } from "../screens/clip-inspect";

const u32 = (value: number) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const box = (type: string, body: number[]) => [...u32(body.length + 8), ...[...type].map((c) => c.charCodeAt(0)), ...body];

const chars = (value: string) => [...value].map((c) => c.charCodeAt(0));

/** The smallest MP4 with a track that states a duration. */
export const mp4 = (durationMs: number, brand = "isom", handler = "vide") => new Uint8Array([
  ...box("ftyp", [...chars(brand), 0, 0, 0, 0]),
  ...box("moov", [
    ...box("mvhd", [...u32(0), ...u32(0), ...u32(0), ...u32(1000), ...u32(durationMs), ...u32(0), ...u32(0)]),
    ...box("trak", box("mdia", box("hdlr", [...u32(0), ...u32(0), ...chars(handler)]))),
  ]),
]);

export const reader = (bytes: Uint8Array): ClipReader => async (offset, length) => bytes.slice(offset, offset + length);
