/** Reads enough of a picked file to prove it is an MP4, MOV or WebM video and to measure it. */
export type ClipReader = (offset: number, length: number) => Promise<Uint8Array>;
export type ClipFacts = { container: "mp4" | "mov" | "webm"; durationMs: number };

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

const brands = new Set(["mp41", "mp42", "isom", "iso2", "avc1", "M4V ", "qt  "]);

async function knownBrand(read: ClipReader) {
  const head = await read(0, 256);
  if (tag(head, 4) !== "ftyp") return false;
  const end = Math.min(view(head).getUint32(0), head.length);
  // The major brand, then the compatible brands after the four-byte minor version.
  for (let at = 8; at + 4 <= end; at += at === 8 ? 8 : 4) if (brands.has(tag(head, at))) return true;
  return false;
}

async function movieHasVideo(read: ClipReader, size: number) {
  const movie = await box(read, "moov", 0, size);
  let offset = movie?.from ?? 0;
  for (let count = 0; movie && count < maxElements; count++) {
    const track = await box(read, "trak", offset, movie.to);
    if (!track) break;
    const media = await box(read, "mdia", track.from, track.to);
    const handler = media && await box(read, "hdlr", media.from, media.to);
    if (handler && tag(await read(handler.from, 12), 8) === "vide") return true;
    offset = track.to;
  }
  return false;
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

async function isWebm(read: ClipReader, size: number) {
  const header = await element(read, 0x1a45dfa3, 0, size);
  const docType = header && await element(read, 0x4282, header.from, header.to);
  if (!docType || docType.to - docType.from > 16) return false;
  // Matroska shares the EBML header; only the DocType tells them apart.
  return String.fromCharCode(...await read(docType.from, docType.to - docType.from)).replace(/\0+$/, "") === "webm";
}

async function webmHasVideo(read: ClipReader, size: number) {
  const segment = await element(read, 0x18538067, 0, size);
  const tracks = segment && await element(read, 0x1654ae6b, segment.from, segment.to);
  let offset = tracks?.from ?? 0;
  for (let count = 0; tracks && count < maxElements; count++) {
    const entry = await element(read, 0xae, offset, tracks.to);
    if (!entry) break;
    const type = await element(read, 0x83, entry.from, entry.to);
    if (type && (await read(type.from, 1))[0] === 1) return true;
    offset = entry.to;
  }
  return false;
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

/** Undefined unless it's an MP4, MOV or WebM with a video track and a finite, positive duration. */
export async function inspectClip(read: ClipReader, size: number): Promise<ClipFacts | undefined> {
  const head = await read(0, 12);
  if (head.length < 12) return;
  // Classic QuickTime has no `ftyp` and starts straight at one of its own atoms.
  const container = view(head).getUint32(0) === 0x1a45dfa3 ? "webm"
    : tag(head, 4) === "ftyp" ? "mp4" : ["moov", "mdat", "wide", "free"].includes(tag(head, 4)) ? "mov" : undefined;
  if (!container) return;
  if (container !== "mov" && !await (container === "webm" ? isWebm : knownBrand)(read, size)) return;
  if (!await (container === "webm" ? webmHasVideo : movieHasVideo)(read, size)) return;
  const durationMs = await (container === "webm" ? webmDuration : movieDuration)(read, size);
  return durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0 ? { container, durationMs } : undefined;
}
