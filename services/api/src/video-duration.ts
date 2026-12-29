import type { AllowedVideoMimeType } from "@courtside/integrations";

function mp4Box(data: Buffer, start: number, end: number, name: string) {
  for (let offset = start; offset + 8 <= end;) {
    const size32 = data.readUInt32BE(offset);
    const header = size32 === 1 ? 16 : 8;
    if (offset + header > end) return;
    const size = size32 === 1 ? Number(data.readBigUInt64BE(offset + 8)) : size32 || end - offset;
    if (!Number.isSafeInteger(size) || size < header || size > end - offset) return;
    if (data.toString("ascii", offset + 4, offset + 8) === name) return [offset + header, offset + size] as const;
    offset += size;
  }
}

function mp4Duration(data: Buffer) {
  const movie = mp4Box(data, 0, data.length, "moov");
  const header = movie && mp4Box(data, ...movie, "mvhd");
  if (!header) return;
  const [start, end] = header;
  const version = data[start];
  if (version === 0 && start + 20 <= end) {
    const duration = data.readUInt32BE(start + 16);
    if (duration !== 0xffffffff) return duration * 1000 / data.readUInt32BE(start + 12);
  }
  if (version === 1 && start + 32 <= end) {
    const duration = data.readBigUInt64BE(start + 24);
    if (duration !== 0xffffffffffffffffn) return Number(duration) * 1000 / data.readUInt32BE(start + 20);
  }
}

function vint(data: Buffer, offset: number, end: number, id: boolean) {
  if (offset >= end || !data[offset]) return;
  const length = Math.clz32(data[offset]) - 23;
  if (offset + length > end || (id && length > 4)) return;
  let value = BigInt(id ? data[offset] : data[offset] & (0xff >> length));
  for (let i = 1; i < length; i++) value = (value << 8n) | BigInt(data[offset + i]);
  return { length, value, unknown: !id && value === (1n << BigInt(7 * length)) - 1n };
}

function ebmlElement(data: Buffer, start: number, end: number, wanted: bigint) {
  for (let offset = start; offset < end;) {
    const id = vint(data, offset, end, true);
    if (!id) return;
    const size = vint(data, offset + id.length, end, false);
    if (!size) return;
    const payload = offset + id.length + size.length;
    if (size.unknown) {
      if (id.value === wanted && wanted === 0x18538067n) return [payload, end] as const;
      return;
    }
    if (size.value > BigInt(end - payload)) return;
    offset = payload + Number(size.value);
    if (id.value === wanted) return [payload, offset] as const;
  }
}

function webmDuration(data: Buffer) {
  const segment = ebmlElement(data, 0, data.length, 0x18538067n);
  const info = segment && ebmlElement(data, ...segment, 0x1549a966n);
  if (!info) return;
  const duration = ebmlElement(data, ...info, 0x4489n);
  if (!duration) return;
  const [start, end] = duration;
  const ticks = end - start === 4 ? data.readFloatBE(start) : end - start === 8 ? data.readDoubleBE(start) : NaN;
  const scale = ebmlElement(data, ...info, 0x2ad7b1n);
  if (scale && (scale[1] - scale[0] < 1 || scale[1] - scale[0] > 8)) return;
  let nanos = scale ? 0 : 1_000_000;
  if (scale) for (let offset = scale[0]; offset < scale[1]; offset++) nanos = nanos * 256 + data[offset];
  return ticks * nanos / 1_000_000;
}

export function videoDurationMs(data: Buffer, contentType: AllowedVideoMimeType) {
  const duration = contentType === "video/webm" ? webmDuration(data) : mp4Duration(data);
  const ms = Math.round(duration ?? NaN);
  return Number.isSafeInteger(ms) && ms > 0 ? ms : undefined;
}
