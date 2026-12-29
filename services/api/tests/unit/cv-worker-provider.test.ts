import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { delimitUntrusted, PROVIDER_INSTRUCTIONS, type ProviderInput } from "@courtside/ai-coach";
import { LocalVideoStorageAdapter } from "@courtside/integrations";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createCvWorkerProvider } from "../../src/integrations/cv-worker-provider.js";
import { videoFixture } from "../video-fixture.js";

let dir: string;
let server: Server | undefined;
let clipVideo: LocalVideoStorageAdapter;
let input: ProviderInput;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cv-worker-"));
  clipVideo = new LocalVideoStorageAdapter({ rootDir: dir, baseUrl: "https://media.test", signingSecret: "test" });
  input = {
    clip: { uploadId: randomUUID(), durationMs: 3000, sizeBytes: videoFixture.length, uploadCompletedAt: Date.now() },
    instructions: PROVIDER_INSTRUCTIONS, untrustedData: delimitUntrusted([]),
    maxInputTokens: 40, maxOutputTokens: 20, timeoutMs: 1000, signal: new AbortController().signal,
  };
});

afterEach(async () => {
  if (server?.listening) await new Promise<void>((resolve) => server!.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

it("does not contact a worker for missing media", async () => {
  const provider = createCvWorkerProvider({ workerUrl: "http://127.0.0.1:1", clipVideo });
  await expect(provider.analyze(input)).rejects.toMatchObject({ message: "clip_media_missing", retryable: false });
});

it.each([
  "not a URL",
  "http://worker.example",
  "https://user:password@worker.example",
  "https://worker.example?token=test",
  "https://worker.example#fragment",
  "https://10.0.0.1",
  "https://100.64.0.1",
  "https://169.254.169.254",
  "https://[::ffff:169.254.169.254]",
  "https://unapproved.example",
])("rejects an invalid or unapproved worker target %s at construction", (workerUrl) => {
  expect(() => createCvWorkerProvider({
    workerUrl, clipVideo, allowedHosts: "worker.example,10.0.0.1,100.64.0.1,169.254.169.254,[::ffff:a9fe:a9fe]",
  })).toThrow("Invalid or unapproved AI_COACH_CV_WORKER_URL");
});

it("validates bounded worker responses and classifies HTTP and network errors", async () => {
  await clipVideo.writeUpload(input.clip.uploadId, videoFixture, { contentType: "video/mp4" });
  const usage = { inputTokens: 0, outputTokens: 0, modelCostMicroUsd: 0, videoCostMicroUsd: 0 };
  let status = 200;
  let response = JSON.stringify({ result: "{}", usage });
  server = createServer((req, res) => {
    req.resume();
    res.writeHead(status);
    res.write(response.slice(0, 20));
    res.end(response.slice(20));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const workerUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const provider = createCvWorkerProvider({ workerUrl, clipVideo, maxResponseBytes: 256 });
  await expect(provider.analyze(input)).resolves.toEqual({ result: "{}", usage });
  response = JSON.stringify({ result: null, usage });
  await expect(provider.analyze(input)).rejects.toMatchObject({ message: "cv_worker_invalid_response", retryable: false });
  response = "x".repeat(257);
  await expect(provider.analyze(input)).rejects.toMatchObject({ message: "cv_worker_response_too_large", retryable: false });
  status = 400;
  await expect(provider.analyze(input)).rejects.toMatchObject({ message: "cv_worker_http_error", retryable: false });
  status = 503;
  await expect(provider.analyze(input)).rejects.toMatchObject({ message: "cv_worker_http_error", retryable: true });
  await new Promise<void>((resolve) => server!.close(() => resolve()));
  await expect(provider.analyze(input)).rejects.toMatchObject({ message: "cv_worker_network_error", retryable: true });
});
