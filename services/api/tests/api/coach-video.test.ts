import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { delimitUntrusted, PROVIDER_INSTRUCTIONS } from "@courtside/ai-coach";
import { LocalVideoStorageAdapter } from "@courtside/integrations";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiServer } from "../../src/app.js";
import { clipPlayback } from "../../src/clip-playback.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";
import { SANDBOX_COACH_TERMS } from "../../src/db/postgres-coach-runner.js";
import { createCvWorkerProvider } from "../../src/integrations/cv-worker-provider.js";
import { coachProviderFixture } from "../coach-provider-fixture.js";
import { videoFixture } from "../video-fixture.js";

const secret = "playback-test-secret";
const webOrigin = "https://app.example";
const uploadPath = "/api/v1/ai-coach/clips/uploads";
const jobsPath = "/api/v1/ai-coach/jobs";
const consentPath = "/api/v1/ai-coach/consent";
const servers: Server[] = [];
let dir: string;

async function listen(server: Server) {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  if (dir) await rm(dir, { force: true, recursive: true });
});

async function setup(withWorker: boolean) {
  dir = await mkdtemp(join(tmpdir(), "api-coach-video-"));
  const origin = "http://127.0.0.1:3001";
  const clipVideo = new LocalVideoStorageAdapter({ rootDir: dir, baseUrl: origin, signingSecret: secret });
  const expected = coachProviderFixture();
  const receive = vi.fn();
  const worker = withWorker ? await listen(createServer(async (req, res) => {
    const body: Buffer[] = [];
    for await (const chunk of req) body.push(chunk as Buffer);
    const form = await new Response(new Uint8Array(Buffer.concat(body)), {
      headers: { "content-type": req.headers["content-type"]! },
    }).formData();
    const file = form.get("video") as File;
    const metadata = JSON.parse(form.get("metadata") as string) as {
      uploadId: string; sizeBytes: number; durationMs: number; maxInputTokens: number; maxOutputTokens: number; timeoutMs: number;
    };
    receive(req.url, req.headers.authorization, file.type, Buffer.from(await file.arrayBuffer()), metadata);
    const result = await expected.analyze({
      ...metadata, clip: { ...metadata, uploadCompletedAt: Date.now() }, signal: new AbortController().signal,
      instructions: PROVIDER_INSTRUCTIONS, untrustedData: delimitUntrusted([]),
    });
    res.end(JSON.stringify({ ...result, result: JSON.parse(result.result) }));
  })) : undefined;
  const store = new MemoryAuthStore();
  const { id } = await store.register({
    email: "video@example.test", role: "player", name: null, isMinor: false, passwordHash: "unused", ageScreenedAt: new Date(),
  });
  const token = randomBytes(32).toString("base64url");
  await store.createSession({ userId: id, sessionToken: token, expires: new Date(Date.now() + 60_000) });
  const base = await listen(createApiServer({
    store, origin, authSecret: secret, allowedOrigins: [webOrigin], clipVideo,
    coach: {
      termsFor: () => SANDBOX_COACH_TERMS,
      provider: worker ? createCvWorkerProvider({ workerUrl: worker, token: "test-token", clipVideo }) : undefined,
    },
  }));
  const local = (url: string) => url.replace(origin, base);
  const api = (path: string, method: string, body?: unknown) => fetch(base + path, {
    method, headers: { authorization: `Bearer ${token}`, "idempotency-key": randomUUID(), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const grant = async () => {
    expect((await api(consentPath, "PUT", { policyVersion: "v1", video: true, health: true })).status).toBe(204);
  };
  await grant();
  const upload = async () => {
    const response = await api(uploadPath, "POST", { contentType: "video/mp4", sizeBytes: videoFixture.length });
    expect(response.status).toBe(201);
    return await response.json() as { id: string; uploadUrl: string };
  };
  const put = (url: string, body: Uint8Array<ArrayBuffer> = new Uint8Array(videoFixture)) =>
    fetch(local(url), { method: "PUT", headers: { "content-type": "video/mp4" }, body });
  return { api, base, clipVideo, grant, id, local, origin, put, receive, upload };
}

describe("AI Coach video HTTP flow", () => {
  it("retries hard deletion after a temporary blob-storage error", async () => {
    const { api, clipVideo, put, upload } = await setup(false);
    const clip = await upload();
    expect((await put(clip.uploadUrl)).status).toBe(204);
    vi.spyOn(clipVideo, "hardDelete").mockRejectedValueOnce(new Error("Temporary storage error"));
    const remove = () => api(`/api/v1/ai-coach/clips/${clip.id}`, "DELETE");
    expect((await remove()).status).toBe(500);
    expect(await clipVideo.headObject(clip.id)).not.toBeNull();
    expect((await remove()).status).toBe(204);
    expect(await clipVideo.headObject(clip.id)).toBeNull();
  });

  it("sends uploaded bytes to the worker and serves private, ranged, expiring playback", async () => {
    const { api, base, clipVideo, grant, id, local, origin, put, receive, upload } = await setup(true);
    const clip = await upload();
    const job = () => api(jobsPath, "POST", { uploadId: clip.id });
    const incomplete = await job();
    expect(incomplete.status).toBe(409);
    expect(await incomplete.json()).toMatchObject({ error: { code: "CLIP_UPLOAD_INCOMPLETE" } });
    const metadataOnly = await fetch(local(clip.uploadUrl), {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ sizeBytes: videoFixture.length, contentType: "video/mp4", durationMs: 3000 }),
    });
    expect(metadataOnly.status).toBe(400);
    expect(await metadataOnly.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    expect((await put(clip.uploadUrl, new Uint8Array())).status).toBe(400);
    expect((await put(clip.uploadUrl, new Uint8Array(1))).status).toBe(400);
    expect((await put(clip.uploadUrl, new Uint8Array(videoFixture.length))).status).toBe(400);
    expect(await clipVideo.headObject(clip.id)).toBeNull();
    expect((await job()).status).toBe(409);
    expect(receive).not.toHaveBeenCalled();

    const longVideo = Buffer.from(videoFixture);
    const movieHeader = longVideo.indexOf("mvhd");
    longVideo.writeUInt32BE(longVideo.readUInt32BE(movieHeader + 16) * 61, movieHeader + 20);
    expect((await put(clip.uploadUrl + "&durationMs=1", new Uint8Array(longVideo))).status).toBe(400);
    expect(await clipVideo.headObject(clip.id)).toBeNull();

    const tagged = Buffer.from(videoFixture);
    const metadataBox = tagged.indexOf("udta");
    const metadataEnd = metadataBox - 4 + tagged.readUInt32BE(metadataBox - 4);
    const gps = Buffer.from("©xyz+30.1234-097.4567/", "latin1");
    gps.copy(tagged, metadataBox + 8);
    const sanitized = Buffer.from(tagged);
    sanitized.write("free", metadataBox);
    sanitized.fill(0, metadataBox + 4, metadataEnd);
    const spoofedUpload = clip.uploadUrl + "&durationMs=1";
    const uploads = await Promise.all([put(spoofedUpload, new Uint8Array(tagged)), put(spoofedUpload, new Uint8Array(tagged))]);
    expect(uploads.map(({ status }) => status).sort()).toEqual([204, 404]);
    const admitted = await job();
    expect(admitted.status).toBe(202);
    const jobPath = admitted.headers.get("location")!;
    const feedbackUrl = await vi.waitFor(async () => {
      const feedback = await api(jobPath + "/feedback", "GET");
      expect(feedback.status).toBe(200);
      return (await feedback.json() as { playbackUrl: string }).playbackUrl;
    }, { timeout: 5_000 });
    expect(receive).toHaveBeenCalledExactlyOnceWith("/analyze", "Bearer test-token", "video/mp4", sanitized, {
      uploadId: clip.id, contentType: "video/mp4", sizeBytes: videoFixture.length, durationMs: 4000,
      maxInputTokens: 4000, maxOutputTokens: 2000, timeoutMs: expect.any(Number),
    });

    const playback = local(feedbackUrl);
    const full = await fetch(playback, { headers: { origin: webOrigin } });
    expect(full.status).toBe(200);
    expect(Object.fromEntries(full.headers)).toMatchObject({
      "accept-ranges": "bytes", "content-type": "video/mp4", "content-length": String(videoFixture.length),
      "cache-control": "private, no-store", "x-content-type-options": "nosniff", "access-control-allow-origin": webOrigin,
      "content-disposition": 'inline; filename="clip.mp4"',
    });
    const played = Buffer.from(await full.arrayBuffer());
    expect(played.includes(gps)).toBe(false);
    expect(played).toEqual(sanitized);
    const head = await fetch(playback, { method: "HEAD", headers: { range: "bytes=0-1" } });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(videoFixture.length));
    expect(await head.text()).toBe("");
    const size = videoFixture.length;
    for (const [range, start, end] of [
      ["bytes=1-4", 1, 4], [`bytes=${size - 5}-`, size - 5, size - 1], ["bytes=-3", size - 3, size - 1],
      [`bytes=${size - 1}-${size + 5}`, size - 1, size - 1],
    ] as const) {
      const part = await fetch(playback, { headers: { range } });
      expect(part.status).toBe(206);
      expect(part.headers.get("content-range")).toBe(`bytes ${start}-${end}/${size}`);
      expect(Buffer.from(await part.arrayBuffer())).toEqual(sanitized.subarray(start, end + 1));
    }
    const invalid = await fetch(playback, { headers: { range: `bytes=${size}-` } });
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get("content-range")).toBe(`bytes */${size}`);
    expect((await fetch(playback + "x")).status).toBe(404);
    expect((await fetch(playback.replace(clip.id, randomUUID()))).status).toBe(404);
    const jobId = jobPath.split("/").at(-1)!;
    expect((await fetch(clipPlayback(base, secret).issue(clip.id, randomUUID(), jobId).playbackUrl)).status).toBe(404);
    expect((await fetch(clipPlayback(base, secret).issue(clip.id, id, randomUUID()).playbackUrl)).status).toBe(404);
    expect((await fetch(playback, { headers: { origin: "https://other.example" } })).status).toBe(403);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() - 60_001);
    const expired = clipPlayback(origin, secret).issue(clip.id, id, jobId).playbackUrl;
    clock.mockRestore();
    expect((await fetch(local(expired))).status).toBe(404);
    expect((await api(consentPath, "DELETE")).status).toBe(204);
    expect((await fetch(playback)).status).toBe(404);
    expect(await clipVideo.headObject(clip.id)).toBeNull();
    await grant();
    expect((await fetch(playback)).status).toBe(404);
    expect((await api(`/api/v1/ai-coach/clips/${clip.id}`, "DELETE")).status).toBe(204);
    expect((await fetch(playback)).status).toBe(404);
    expect(await clipVideo.headObject(clip.id)).toBeNull();
  });

  it("rate limits signed playback requests before accessing storage", async () => {
    const { base, id, clipVideo } = await setup(false);
    const media = vi.spyOn(clipVideo, "headObject");
    const url = clipPlayback(base, secret).issue(randomUUID(), id, randomUUID()).playbackUrl;
    for (let attempt = 0; attempt < 180; attempt++) {
      expect((await fetch(url, { method: "HEAD" })).status).toBe(404);
    }
    const limited = await fetch(url, { method: "HEAD" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).not.toBeNull();
    expect(media).not.toHaveBeenCalled();
  });

  it("cleans up a video written after its clip was deleted", async () => {
    const { api, clipVideo, put, upload } = await setup(false);
    const clip = await upload();
    const originalWrite = clipVideo.writeUpload.bind(clipVideo);
    let entered!: () => void;
    let release!: () => void;
    const writeEntered = new Promise<void>((resolve) => { entered = resolve; });
    const writeReleased = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(clipVideo, "writeUpload").mockImplementationOnce(async (...args) => {
      entered();
      await writeReleased;
      return originalWrite(...args);
    });
    const pending = put(clip.uploadUrl);
    await writeEntered;
    try {
      expect((await api(`/api/v1/ai-coach/clips/${clip.id}`, "DELETE")).status).toBe(204);
    } finally {
      release();
    }
    expect((await pending).status).toBe(404);
    expect(await clipVideo.headObject(clip.id)).toBeNull();
  });

  it("invalidates an unexpired grant when only the issuing job is deleted", async () => {
    const { api, clipVideo, local, put, upload } = await setup(true);
    const clip = await upload();
    expect((await put(clip.uploadUrl)).status).toBe(204);
    const admitted = await api(jobsPath, "POST", { uploadId: clip.id });
    expect(admitted.status).toBe(202);
    const jobPath = admitted.headers.get("location")!;
    const playback = await vi.waitFor(async () => {
      const feedback = await api(jobPath + "/feedback", "GET");
      expect(feedback.status).toBe(200);
      return local((await feedback.json() as { playbackUrl: string }).playbackUrl);
    });
    expect((await fetch(playback, { method: "HEAD" })).status).toBe(200);
    expect((await api(jobPath, "DELETE")).status).toBe(204);
    expect(await clipVideo.headObject(clip.id)).not.toBeNull();
    expect((await fetch(playback)).status).toBe(404);
    expect((await fetch(playback, { method: "HEAD" })).status).toBe(404);
  });

  it("does not produce sample feedback when the worker is unconfigured", async () => {
    const { api, put, upload } = await setup(false);
    const clip = await upload();
    expect((await put(clip.uploadUrl)).status).toBe(204);
    const admitted = await api(jobsPath, "POST", { uploadId: clip.id });
    expect(admitted.status).toBe(202);
    const job = admitted.headers.get("location")!;
    await vi.waitFor(async () => {
      expect(await (await api(job, "GET")).json()).toMatchObject({ status: "failed", failureCode: "ANALYSIS_FAILED" });
    });
    const feedback = await api(job + "/feedback", "GET");
    expect(await feedback.json()).toMatchObject({ error: { code: "AI_COACH_FEEDBACK_UNAVAILABLE" } });
  });
});
