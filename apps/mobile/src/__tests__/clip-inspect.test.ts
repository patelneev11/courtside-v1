import { afterEach, expect, it, vi } from "vitest";
import { inspectClip } from "../screens/clip-inspect";
import { clipAllowed, clipPolicy } from "../screens/clip-policy";
import { mp4, reader } from "./clip-fixtures";

afterEach(() => vi.unstubAllEnvs());

/** An EBML element with a one-byte size. */
const el = (id: number[], body: number[]) => [...id, 0x80 | body.length, ...body];
const webm = (withDuration: boolean, docType = "webm", trackType = 1) => new Uint8Array([
  ...el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], [...docType].map((c) => c.charCodeAt(0)))),
  ...el([0x18, 0x53, 0x80, 0x67], [
    ...el([0x15, 0x49, 0xa9, 0x66],
      withDuration ? el([0x44, 0x89], [0x45, 0x9c, 0x40, 0x00]) : el([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40])),
    ...el([0x16, 0x54, 0xae, 0x6b], el([0xae], el([0x83], [trackType]))),
  ]),
]);
const inspect = (bytes: Uint8Array) => inspectClip(reader(bytes), bytes.length);

it("measures MP4 and WebM and rejects anything it can't", async () => {
  expect(await inspect(mp4(4000))).toEqual({ container: "mp4", durationMs: 4000 });
  expect(await inspect(webm(true))).toEqual({ container: "webm", durationMs: 5000 });
  expect(await inspect(webm(false))).toBeUndefined();
  expect(await inspect(mp4(0))).toBeUndefined();
  expect(await inspect(new TextEncoder().encode("<html>not a video</html>"))).toBeUndefined();
});

it("rejects Matroska, unknown brands and files without a video track", async () => {
  for (const bytes of [webm(true, "matroska"), webm(true, "webm", 2), mp4(4000, "heic"), mp4(4000, "isom", "soun")]) {
    expect(await inspect(bytes)).toBeUndefined();
  }
  expect(await inspect(mp4(4000, "qt  "))).toEqual({ container: "mp4", durationMs: 4000 });
});

it("accepts a QuickTime file without ftyp, only as video/quicktime", async () => {
  const classic = mp4(4000).slice(16);
  expect(await inspect(classic)).toEqual({ container: "mov", durationMs: 4000 });
  expect(await inspect(mp4(4000, "isom", "soun").slice(16))).toBeUndefined();
  const clip = { name: "a.mov", type: "video/quicktime", size: classic.length, read: reader(classic) };
  const policy = { contentTypes: ["video/quicktime", "video/mp4"], maxBytes: 1000, maxDurationMs: 5000 };
  expect(await clipAllowed(clip as never, policy)).toBe(true);
  expect(await clipAllowed({ ...clip, name: "a.mp4", type: "video/mp4" } as never, policy)).toBe(false);
});

it("requires type, name, container, size and duration to agree", async () => {
  vi.stubEnv("EXPO_PUBLIC_AI_COACH_CLIP_CONTENT_TYPES", "video/mp4,video/webm,video/x-msvideo");
  vi.stubEnv("EXPO_PUBLIC_AI_COACH_MAX_CLIP_BYTES", "1000");
  vi.stubEnv("EXPO_PUBLIC_AI_COACH_MAX_CLIP_DURATION_MS", "5000");
  const policy = clipPolicy()!;
  expect(policy.contentTypes).toEqual(["video/mp4", "video/webm"]);
  const clip = { name: "a.mp4", type: "video/mp4", size: 100, body: null, read: reader(mp4(5000)) };
  expect(await clipAllowed(clip, policy)).toBe(true);
  for (const bad of [{ name: "a.exe" }, { type: "video/webm", name: "a.webm" }, { size: 1001 }, { size: 0 }, { read: reader(mp4(5001)) }]) {
    expect(await clipAllowed({ ...clip, ...bad }, policy)).toBe(false);
  }
  expect(await clipAllowed({ ...clip, type: "constructor" }, { ...policy, contentTypes: ["constructor"] })).toBe(false);
  vi.stubEnv("EXPO_PUBLIC_AI_COACH_MAX_CLIP_BYTES", "Infinity");
  expect(clipPolicy()).toBeNull();
});
