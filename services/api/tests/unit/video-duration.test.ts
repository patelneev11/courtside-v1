import { expect, it } from "vitest";
import { stripVideoMetadata, videoDurationMs } from "../../src/video-duration.js";
import { videoFixture } from "../video-fixture.js";

function box(type: string, bytes: Buffer) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(header.length + bytes.length);
  header.write(type, 4);
  return Buffer.concat([header, bytes]);
}

function element(id: string, value: Buffer) {
  return Buffer.concat([Buffer.from(id, "hex"), Buffer.of(0x80 | value.length), value]);
}

it("reads a v0 MP4 duration from a complete video file", () => {
  expect(videoDurationMs(videoFixture, "video/mp4")).toBe(4000);
});

it("reads a v1 QuickTime duration with a 64-bit tick count", () => {
  const mvhd = Buffer.alloc(32);
  mvhd[0] = 1;
  mvhd.writeUInt32BE(1_000_000_000, 20);
  mvhd.writeBigUInt64BE(5_500_000_000n, 24);
  const mov = Buffer.concat([
    box("ftyp", Buffer.from("qt  \0\0\0\0")), box("free", Buffer.alloc(4)), box("moov", box("mvhd", mvhd)),
  ]);
  expect(videoDurationMs(mov, "video/quicktime")).toBe(5500);
  expect(videoDurationMs(mov.subarray(0, -1), "video/quicktime")).toBeUndefined();
});

it("reads WebM float durations and explicit or default timestamp scales", () => {
  const ebml = element("1a45dfa3", Buffer.alloc(0));
  const duration4 = Buffer.alloc(4);
  duration4.writeFloatBE(9000);
  const info = element("1549a966", Buffer.concat([
    element("2ad7b1", Buffer.from("07a120", "hex")), element("4489", duration4),
  ]));
  expect(videoDurationMs(Buffer.concat([ebml, element("18538067", info)]), "video/webm")).toBe(4500);

  const duration8 = Buffer.alloc(8);
  duration8.writeDoubleBE(1234.75);
  const streamingHeader = Buffer.from("1853806701ffffffffffffff", "hex");
  expect(videoDurationMs(Buffer.concat([
    ebml, streamingHeader, element("1549a966", element("4489", duration8)),
  ]), "video/webm")).toBe(1235);
  expect(videoDurationMs(Buffer.concat([ebml, streamingHeader]), "video/webm")).toBeUndefined();
});

it("rejects missing or invalid duration metadata", () => {
  const mvhd = Buffer.alloc(20);
  mvhd.writeUInt32BE(12, 16);
  expect(videoDurationMs(box("moov", box("mvhd", mvhd)), "video/mp4")).toBeUndefined();
  expect(videoDurationMs(Buffer.alloc(0), "video/webm")).toBeUndefined();
});

it("replaces WebM tags with padding without moving the media", () => {
  const duration = Buffer.alloc(4);
  duration.writeFloatBE(4000);
  const info = element("1549a966", element("4489", duration));
  const tags = element("1254c367", Buffer.from("location=30.12,-97.45"));
  const cluster = element("1f43b675", Buffer.alloc(0));
  const file = element("18538067", Buffer.concat([info, tags, cluster]));
  expect(stripVideoMetadata(file, "video/webm")).toBe(true);
  expect(file.includes(Buffer.from("location"))).toBe(false);
  expect(file.subarray(-cluster.length)).toEqual(cluster);
  expect(videoDurationMs(file, "video/webm")).toBe(4000);
});

it("strips preceding WebM tags without changing an unknown-size Cluster or the remaining Segment", () => {
  const duration = Buffer.alloc(4);
  duration.writeFloatBE(4000);
  const info = element("1549a966", element("4489", duration));
  const tags = element("1254c367", Buffer.from("location=30.12,-97.45"));
  const remainder = Buffer.concat([
    Buffer.from("1f43b67501ffffffffffffff", "hex"),
    element("e7", Buffer.of(0)),
    element("1f43b675", element("e7", Buffer.of(20))),
  ]);
  const file = Buffer.concat([
    element("1a45dfa3", Buffer.alloc(0)),
    Buffer.from("1853806701ffffffffffffff", "hex"),
    info, tags, remainder,
  ]);

  expect(stripVideoMetadata(file, "video/webm")).toBe(true);
  expect(file.includes(Buffer.from("location"))).toBe(false);
  expect(file.subarray(-remainder.length)).toEqual(remainder);
  expect(videoDurationMs(file, "video/webm")).toBe(4000);
});
