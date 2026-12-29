import type { VideoRange } from "./types.js";

export function parseHttpRange(rangeHeader: string | undefined, totalSize: number): VideoRange {
  if (!Number.isSafeInteger(totalSize) || totalSize < 0) throw new RangeError("Invalid object size");

  const headers: VideoRange["headers"] = {
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Content-Length": String(totalSize),
    "X-Content-Type-Options": "nosniff",
  };
  if (rangeHeader === undefined) {
    return { status: 200, start: 0, end: totalSize - 1, contentLength: totalSize, headers };
  }

  const invalid = (): VideoRange => ({
    status: 416, start: 0, end: -1, contentLength: 0,
    headers: { ...headers, "Content-Range": `bytes */${totalSize}`, "Content-Length": "0" },
  });
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match || totalSize === 0) return invalid();
  const [, first, last] = match;
  if (!first && !last) return invalid();

  const start = first ? Number(first) : Math.max(0, totalSize - Number(last));
  const end = first && last ? Math.min(Number(last), totalSize - 1) : totalSize - 1;
  if (start > end) return invalid();

  const contentLength = end - start + 1;
  return {
    status: 206, start, end, contentLength,
    headers: {
      ...headers,
      "Content-Range": `bytes ${start}-${end}/${totalSize}`,
      "Content-Length": String(contentLength),
    },
  };
}
