/** Reads enough of a picked file to prove it is an MP4, MOV or WebM video and to measure it. */
export type ClipReader = (offset: number, length: number) => Promise<Uint8Array>;
export type ClipFacts = { container: "mp4" | "webm"; durationMs: number };

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const tag = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
const maxElements = 512;

/** The first ISO base media box of the given type inside `[from, to)`. */
async function box(read: ClipReader, type: string, from: number, to: number) {
  let offset = from;
  for (let count = 0; count < maxElements && offset + 8 <= to; count++) {
    const header = await read(offset, 16);
    if (header.length < 8) return;
    let size = view(header).getUint32(0), start = 8;
    if (size === 1 && header.length >= 16) {
      size = Number(view(header).getBigUint64(8));
      start = 16;
    } else if (size === 0) size = to - offset;
    if (size < start) return;
    if (tag(header, 4) === type) return { from: offset + start, to: Math.min(offset + size, to) };
    offset += size;
  }
}

async function movieDuration(read: ClipReader, size: number) {
  const movie = await box(read, "moov", 0, size);
  const head = movie && await box(read, "mvhd", movie.from, movie.to);
  if (!head) return;
  const bytes = await read(head.from, 32);
  if (bytes.length < 20) return;
  const data = view(bytes);
  const long = bytes[0] === 1;
  if (long && bytes.length < 32) return;
  const scale = data.getUint32(long ? 20 : 12);
  const length = long ? Number(data.getBigUint64(24)) : data.getUint32(16);
  return scale ? (length / scale) * 1000 : undefined;
}

/** EBML variable-length integer. IDs keep their marker bit; sizes drop it, and all ones means unknown. */
function vint(bytes: Uint8Array, at: number, keepMarker: boolean) {
  const first = bytes[at];
  if (!first) return;
  const length = Math.clz32(first) - 23;
  if (length > 8 || at + length > bytes.length) return;
  let value = keepMarker ? first : first & (0xff >> length);
  let unknown = !keepMarker && value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    value = value * 256 + bytes[at + i];
    unknown = unknown && bytes[at + i] === 0xff;
  }
  return { value: unknown ? Infinity : value, length };
}

async function element(read: ClipReader, id: number, from: number, to: number) {
  let offset = from;
  for (let count = 0; count < maxElements && offset < to; count++) {
    const header = await read(offset, 12);
    const found = vint(header, 0, true);
    const size = found && vint(header, found.length, false);
    if (!found || !size) return;
    const start = offset + found.length + size.length;
    if (found.value === id) return { from: start, to: Math.min(start + size.value, to) };
    offset = start + size.value;
  }
}

async function webmDuration(read: ClipReader, size: number) {
  const segment = await element(read, 0x18538067, 0, size);
  const info = segment && await element(read, 0x1549a966, segment.from, segment.to);
  if (!info) return;
  const duration = await element(read, 0x4489, info.from, info.to);
  if (!duration) return;
  const scale = await element(read, 0x2ad7b1, info.from, info.to);
  // Timestamps are in units of `scale` nanoseconds.
  const unit = scale ? (await read(scale.from, scale.to - scale.from)).reduce((sum, byte) => sum * 256 + byte, 0) : 1_000_000;
  const bytes = await read(duration.from, duration.to - duration.from);
  const value = bytes.length === 4 ? view(bytes).getFloat32(0) : bytes.length === 8 ? view(bytes).getFloat64(0) : NaN;
  return (value * unit) / 1_000_000;
}

/** Undefined when the container isn't one we accept or states no finite, positive duration. */
export async function inspectClip(read: ClipReader, size: number): Promise<ClipFacts | undefined> {
  const head = await read(0, 12);
  if (head.length < 12) return;
  const container = view(head).getUint32(0) === 0x1a45dfa3 ? "webm"
    : ["ftyp", "moov", "mdat", "wide", "free"].includes(tag(head, 4)) ? "mp4" : undefined;
  if (!container) return;
  const durationMs = await (container === "webm" ? webmDuration : movieDuration)(read, size);
  return durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0 ? { container, durationMs } : undefined;
}
