import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { delimitUntrusted, PROVIDER_INSTRUCTIONS, type ProviderInput } from "@courtside/ai-coach";
import { LocalVideoStorageAdapter } from "@courtside/integrations";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalCvProvider } from "../../src/integrations/local-cv-provider.js";
import { videoFixture } from "../video-fixture.js";

const { execFile } = vi.hoisted(() => ({
  execFile: vi.fn<(bin: string, args: string[], options: unknown, done: (error: Error | null, output: string) => void) => EventEmitter>(),
}));
vi.mock("node:child_process", () => ({ execFile }));

let dir: string;
let storage: LocalVideoStorageAdapter;
let input: ProviderInput;

beforeEach(async () => {
  execFile.mockReset();
  dir = await mkdtemp(join(tmpdir(), "courtside-local-cv-"));
  storage = new LocalVideoStorageAdapter({ rootDir: dir, baseUrl: "http://localhost", signingSecret: "test" });
  input = {
    clip: { uploadId: randomUUID(), durationMs: 4000, sizeBytes: videoFixture.length, uploadCompletedAt: Date.now() },
    instructions: PROVIDER_INSTRUCTIONS, untrustedData: delimitUntrusted([]),
    maxInputTokens: 4000, maxOutputTokens: 2000, timeoutMs: 1000, signal: new AbortController().signal,
  };
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it("never starts pose analysis for a clip whose video is missing or deleted", async () => {
  const provider = createLocalCvProvider(storage);
  await expect(provider.analyze(input)).rejects.toMatchObject({ message: "no_video_uploaded", retryable: false });
  await storage.writeUpload(input.clip.uploadId, videoFixture, { contentType: "video/mp4" });
  await storage.hardDelete(input.clip.uploadId);
  await expect(provider.analyze(input)).rejects.toMatchObject({ message: "no_video_uploaded", retryable: false });
  expect(execFile).not.toHaveBeenCalled();
});

it("passes the adapter's stored bytes to the analyzer and does not mask analyzer errors", async () => {
  let analyzed: Buffer | undefined;
  execFile.mockImplementation((_bin, args, _options, done) => {
    const child = new EventEmitter();
    void readFile(args[args.indexOf("--video") + 1]!).then((bytes) => {
      analyzed = bytes;
      done(null, '{"error":"no_pose_detected"}');
    }, (error: Error) => done(error, "")).finally(() => child.emit("close"));
    return child;
  });
  await storage.writeUpload(input.clip.uploadId, videoFixture, { contentType: "video/mp4" });
  await expect(createLocalCvProvider(storage).analyze(input))
    .rejects.toMatchObject({ message: "no_pose_detected", retryable: false });
  expect(execFile).toHaveBeenCalledTimes(1);
  const [bin, args] = execFile.mock.calls[0]!;
  expect(bin).toBe("python3");
  expect(args[0]).toMatch(/pose_analyzer\.py$/);
  expect(args.slice(-2)).toEqual(["--clip-duration-ms", "4000"]);
  expect(analyzed).toEqual(videoFixture);
  await expect(readFile(args[args.indexOf("--video") + 1]!)).rejects.toMatchObject({ code: "ENOENT" });
});
