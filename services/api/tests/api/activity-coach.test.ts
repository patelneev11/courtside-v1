import { type AdmissionTerms, type ClipProvider } from "@courtside/ai-coach";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiServer } from "../../src/app.js";
import { sessionCookieName, sessionCsrfToken } from "../../src/auth/session.js";
import { MemoryActivityStore } from "../../src/db/activity-store.js";
import { SandboxCoachStore } from "../../src/db/ai-coach-store.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";
import { coachProviderFixture } from "../coach-provider-fixture.js";

const origin = "https://activity.example.test";
const policyVersion = "version-2";
const consent = { policyVersion, video: true, health: true };
const times = { startsAt: "2025-08-11T12:00:00Z", endsAt: "2025-08-11T13:00:00Z" };
const clipRequest = { contentType: "video/mp4", sizeBytes: 100 };
const measurement = { ...clipRequest, durationMs: 2000, method: "PUT" };
let auth: MemoryAuthStore;
let activity: MemoryActivityStore;
let coach: SandboxCoachStore;
let server: Server;
let base: string;
let terms: AdmissionTerms | undefined;
type Actor = { id: string; token: string };
let player: Actor;
let other: Actor;
let outsider: Actor;

async function actor(name: string, screening: "adult" | "minor" | "unknown" = "adult", role: "player" | "coach" = "player") {
  const { id } = await auth.register({
    name, email: `${name}@example.test`, passwordHash: "unused", role, isMinor: screening === "minor",
    ageScreenedAt: screening === "unknown" ? null : new Date(),
  });
  const token = randomBytes(32).toString("base64url");
  await auth.createSession({ sessionToken: token, userId: id, expires: new Date(Date.now() + 60_000) });
  return { id, token };
}

async function start(provider: ClipProvider = coachProviderFixture(), perActor = 30, maxReceipts?: number) {
  if (maxReceipts !== undefined) activity = new MemoryActivityStore(maxReceipts);
  server = createApiServer({
    store: auth, activity, coach: { store: coach, termsFor: () => terms, provider }, origin,
    authSecret: "test-only-key", activityRateLimit: { perActor, windowMs: 60_000 },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No HTTP port");
  base = `http://127.0.0.1:${address.port}/api/v1`;
}

beforeEach(async () => {
  auth = new MemoryAuthStore();
  activity = new MemoryActivityStore();
  coach = new SandboxCoachStore(policyVersion);
  terms = {
    limits: {
      maxClipBytes: 1_000, maxClipDurationMs: 5_000, maxInputTokens: 10, maxOutputTokens: 10,
      worstCaseCallMicroUsd: 10, globalDailyCapMicroUsd: 10_000, globalMonthlyCapMicroUsd: 100_000,
    },
    userAllowance: { monthlyAnalyses: 10, monthlySpendCapMicroUsd: 1_000 },
  };
  [player, other, outsider] = await Promise.all([actor("Alice"), actor("Bob"), actor("Casey")]);
});

afterEach(async () => {
  if (server?.listening) await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
});

function request(method: string, path: string, who?: Actor, body?: unknown, key: string | null = randomUUID()) {
  const headers: Record<string, string> = {};
  if (who) headers.authorization = `Bearer ${who.token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (key !== null && method !== "GET") headers["idempotency-key"] = key;
  return fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function error(response: Promise<Response>, status: number, code: string) {
  const res = await response;
  expect(res.status).toBe(status);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ error: { code, details: {}, requestId: expect.any(String), message: expect.any(String) } });
  return res;
}
async function response(res: Promise<Response>, status: number) {
  const replied = await res;
  expect(replied.status).toBe(status);
  expect(replied.headers.get("cache-control")).toBe("no-store");
  return replied;
}
const location = (res: Response) => {
  const path = res.headers.get("location");
  expect(path).toMatch(/^\/api\/v1\//);
  return path!.slice("/api/v1".length);
};
const json = async (res: Promise<Response>, status: number) => (await response(res, status)).json();
const createPost = async (who: Actor, text: string, visibility?: "community") =>
  location(await response(request("POST", "/feed", who, { text, visibility }), 201));

describe("activity logs", () => {
  it("authenticates players, requires browser CSRF and validates writes", async () => {
    await start();
    await error(request("GET", "/sessions"), 401, "UNAUTHENTICATED");
    await error(request("GET", "/sessions", await actor("Coach", "adult", "coach")), 403, "FORBIDDEN");
    await error(request("POST", "/sessions", player, times, null), 400, "VALIDATION_ERROR");
    await error(request("POST", "/sessions", player, { ...times, endsAt: times.startsAt }), 400, "VALIDATION_ERROR");
    const headers = {
      cookie: `${sessionCookieName}=${player.token}`, "content-type": "application/json", "idempotency-key": "cookie",
    };
    const write = (extensions: Record<string, string>) => fetch(base + "/sessions", {
      method: "POST", headers: { ...headers, ...extensions }, body: JSON.stringify(times),
    });
    await error(write({ origin }), 403, "CSRF_INVALID");
    await error(write({ origin: "https://foreign.example.test", "x-csrf-token": sessionCsrfToken(player.token) }), 403, "CSRF_INVALID");
    await response(write({ origin, "x-csrf-token": sessionCsrfToken(player.token) }), 201);
  });

  it("keeps every log private, enforces health consent separately, and binds cursors and write receipts", async () => {
    await start();
    const minor = await actor("Minor", "minor");
    expect(await json(request("GET", "/sessions", minor), 200)).toEqual({ items: [], nextCursor: null });
    const input = { ...times, caloriesBurned: 0, distanceMeters: null };
    await error(request("POST", "/sessions", minor, input, "metrics"), 403, "CONSENT_REQUIRED");
    activity.setActivityHealthConsent(minor.id, true);
    const created = await response(request("POST", "/sessions", minor, input, "metrics"), 201);
    const url = location(created);
    expect(await created.json()).toMatchObject({ ...input, id: url.split("/").at(-1) });
    expect(location(await response(request("POST", "/sessions", minor, input, "metrics"), 201))).toBe(url);
    await error(request("POST", "/sessions", minor, { ...input, caloriesBurned: 1 }, "metrics"), 409, "IDEMPOTENCY_CONFLICT");
    await error(request("GET", url, other), 404, "SESSION_NOT_FOUND");
    await error(request("GET", "/sessions/bad-id", minor), 400, "VALIDATION_ERROR");
    expect(await json(request("GET", url, minor), 200)).not.toHaveProperty("ownerId");
    activity.setActivityHealthConsent(minor.id, false);
    await error(request("POST", "/sessions", minor, input, "metrics"), 403, "CONSENT_REQUIRED");
    await response(request("POST", "/sessions", minor, {
      startsAt: times.endsAt, endsAt: "2025-08-11T14:00:00Z",
    }), 201);
    const first = await json(request("GET", "/sessions?limit=1", minor), 200);
    expect(first.items).toHaveLength(1);
    const tail = `?limit=1&cursor=${first.nextCursor}`;
    expect(await json(request("GET", "/sessions" + tail, minor), 200)).toMatchObject({ nextCursor: null });
    await error(request("GET", "/sessions" + tail, other), 400, "VALIDATION_ERROR");
    await error(request("GET", "/feed" + tail, minor), 400, "VALIDATION_ERROR");
    await error(request("GET", "/sessions?limit=0", minor), 400, "VALIDATION_ERROR");
  });
});

describe("social feed", () => {
  it("defaults to private, restricts community actions, and applies owner-scoped deletes", async () => {
    await start();
    const minor = await actor("Minor", "minor");
    const unknown = await actor("Unknown", "unknown");
    const path = await createPost(minor, "Private");
    expect(await json(request("GET", path, minor), 200)).toMatchObject({ visibility: "private", viewerIsAuthor: true });
    await error(request("GET", path, player), 404, "POST_NOT_FOUND");
    await error(request("GET", path + "/comments", minor), 404, "POST_NOT_FOUND");
    await error(request("PUT", path + "/kudos", minor), 404, "POST_NOT_FOUND");
    await error(request("DELETE", path, player), 404, "POST_NOT_FOUND");
    const input = { text: "Community", visibility: "community" };
    await error(request("POST", "/feed", minor, input), 403, "MINOR_SOCIAL_RESTRICTED");
    await error(request("POST", "/feed", unknown, input), 403, "AGE_INELIGIBLE");
    await error(request("POST", "/feed", player, { text: "", sessionId: randomUUID() }), 400, "VALIDATION_ERROR");
    const publicPath = await createPost(player, "Public", "community");
    await error(request("POST", publicPath + "/comments", minor, { text: "Hey" }), 403, "MINOR_SOCIAL_RESTRICTED");
    await error(request("PUT", publicPath + "/kudos", unknown), 403, "AGE_INELIGIBLE");
    await response(request("DELETE", path, minor, undefined, "delete"), 204);
    await response(request("DELETE", path, minor, undefined, "delete"), 204);
    await error(request("GET", path, minor), 404, "POST_NOT_FOUND");
  });

  it("filters both block directions and age eligibility before interaction counts and pages", async () => {
    await start();
    const post = await createPost(player, "Public", "community");
    const hidden = await createPost(other, "Hidden", "community");
    const privatePost = await createPost(outsider, "Only Casey");
    for (const who of [other, outsider]) {
      await response(request("PUT", post + "/kudos", who), 204);
      await response(request("PUT", post + "/kudos", who), 204);
      await response(request("POST", post + "/comments", who, { text: "Well played" }), 201);
    }
    await error(request("POST", post + "/comments", outsider, { text: "" }), 400, "VALIDATION_ERROR");
    expect(await json(request("GET", post, player), 200)).toMatchObject({ kudosCount: 2, commentCount: 2 });
    for (const [from, to] of [[player, other], [other, player]]) {
      activity.setBlock(from.id, to.id, true);
      await error(request("GET", hidden, player), 404, "POST_NOT_FOUND");
      await error(request("DELETE", post + "/kudos", other), 404, "POST_NOT_FOUND");
      expect(await json(request("GET", "/feed?limit=1", player), 200)).toMatchObject({
        items: [{ id: post.split("/").at(-1), kudosCount: 1, commentCount: 1 }], nextCursor: null,
      });
      expect(await json(request("GET", post + "/comments?limit=1", player), 200)).toMatchObject({
        items: [{ authorDisplayName: "Casey" }], nextCursor: null,
      });
      activity.setBlock(from.id, to.id, false);
    }
    await error(request("GET", privatePost, player), 404, "POST_NOT_FOUND");
    auth.setAgeScreening(outsider.id, null, false);
    expect(await json(request("GET", post, player), 200)).toMatchObject({ kudosCount: 1, commentCount: 1 });
    await response(request("DELETE", post + "/kudos", outsider), 204);
    await response(request("DELETE", post, player), 204);
    expect(activity.comments(post.split("/").at(-1)!)).toEqual([]);
    expect(activity.kudos(post.split("/").at(-1)!)).toEqual([]);
  });

  it("rejects fingerprint reuse and throttles writes with Retry-After", async () => {
    await start(undefined, 1);
    const initial = await response(request("POST", "/feed", player, { text: "A" }, "same"), 201);
    expect(location(await response(request("POST", "/feed", player, { text: "A" }, "same"), 201))).toBe(location(initial));
    await error(request("POST", "/feed", player, { text: "B" }, "same"), 409, "IDEMPOTENCY_CONFLICT");
    const throttled = await error(request("POST", "/feed", player, { text: "A" }), 429, "RATE_LIMITED");
    expect(Number(throttled.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("leaderboards", () => {
  it("validates venue scopes and ranks only opted-in, verified, unblocked adult players", async () => {
    await start();
    const clubId = randomUUID();
    const minor = await actor("Minor", "minor");
    const scope = { city: "Albany", state: "NY" };
    const city = "/leaderboards?city=Albany&state=NY";
    const club = `/leaderboards?clubId=${clubId}`;
    const settings = "/leaderboards/me/visibility";
    expect(await json(request("GET", settings, player), 200)).toEqual({ visible: false });
    await error(request("PUT", settings, minor, { visible: true }), 403, "MINOR_LEADERBOARD_RESTRICTED");
    await error(request("GET", "/leaderboards?city=Albany", player), 400, "VALIDATION_ERROR");
    await error(request("GET", club, player), 404, "LEADERBOARD_SCOPE_NOT_FOUND");
    activity.setVerifiedRatings({ clubId }, []);
    activity.setVerifiedRatings({ clubId, courtName: "A" }, []);
    expect(await json(request("GET", club, player), 200)).toEqual({ items: [], nextCursor: null });
    expect(await json(request("GET", club + "&courtName=A", player), 200)).toEqual({ items: [], nextCursor: null });
    activity.setVerifiedRatings(scope, [minor, other, outsider, player].map((account, i) =>
      ({ playerId: account.id, courtsideRating: 1500 - i })));
    activity.setVisible(minor.id, true);
    for (const who of [player, other, outsider]) {
      expect(await json(request("PUT", settings, who, { visible: true }), 200)).toEqual({ visible: true });
    }
    activity.setBlock(other.id, player.id, true);
    const first = await json(request("GET", city + "&limit=1", player), 200);
    expect(first.items).toEqual([{ rank: 1, displayName: "Casey", courtsideRating: 1498 }]);
    expect(await json(request("GET", city + "&cursor=" + first.nextCursor, player), 200)).toEqual({
      items: [{ rank: 2, displayName: "Alice", courtsideRating: 1497 }], nextCursor: null,
    });
    await error(request("GET", club + "&cursor=" + first.nextCursor, player), 400, "VALIDATION_ERROR");
    await response(request("PUT", settings, outsider, { visible: false }), 200);
    expect(await json(request("GET", city, player), 200)).toEqual({
      items: [{ rank: 1, displayName: "Alice", courtsideRating: 1497 }], nextCursor: null,
    });
  });
});

const grantPath = "/ai-coach/consent";
const uploadPath = "/ai-coach/clips/uploads";
const jobsPath = "/ai-coach/jobs";
async function grant(who: Actor, key?: string) {
  return response(request("PUT", grantPath, who, consent, key), 204);
}
async function upload(who: Actor, complete = true) {
  const clip = await json(request("POST", uploadPath, who, clipRequest), 201);
  if (complete) expect(coach.completeUpload(clip.uploadUrl, measurement)).toBe(true);
  return clip as { id: string; uploadUrl: string };
}
async function admit(who: Actor, uploadId: string, key?: string) {
  return location(await response(request("POST", jobsPath, who, { uploadId }, key), 202));
}

describe("AI Coach sandbox", () => {
  it("validates current purpose-specific consent, eligibility and entitlement; fences prior grants and replays", async () => {
    await start();
    const minor = await actor("Minor", "minor");
    await error(request("PUT", grantPath, minor, consent), 403, "MINOR_AI_COACH_RESTRICTED");
    await error(request("PUT", grantPath, player, { ...consent, health: false }), 400, "VALIDATION_ERROR");
    await error(request("PUT", grantPath, player, { ...consent, policyVersion: "obsolete" }), 409, "CONSENT_VERSION_MISMATCH");
    await error(request("POST", uploadPath, player, clipRequest), 403, "CONSENT_REQUIRED");
    await grant(player, "old");
    terms = undefined;
    await error(request("POST", uploadPath, player, clipRequest), 403, "ENTITLEMENT_REQUIRED");
    await response(request("DELETE", grantPath, player), 204);
    await grant(player, "old");
    expect(coach.current(player.id)).toBeUndefined();
    await response(request("DELETE", grantPath, minor), 204);
  });

  it("throttles repeated consent withdrawals with new keys", async () => {
    await start(undefined, 1);
    await response(request("DELETE", grantPath, player, undefined, "withdrawal"), 204);
    await response(request("DELETE", grantPath, player, undefined, "withdrawal"), 204);
    const throttled = await error(request("DELETE", grantPath, player), 429, "RATE_LIMITED");
    expect(Number(throttled.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it.each(["expired", "evicted"])("does not restore revoked consent with an %s grant receipt", async (mode) => {
    await start(undefined, 30, mode === "evicted" ? 1 : undefined);
    const time = Date.now();
    await auth.updateSession({ sessionToken: player.token, expires: new Date(time + 48 * 60 * 60 * 1000) });
    const clock = vi.spyOn(Date, "now").mockReturnValue(time);
    try {
      await grant(player, "initial");
      await grant(player, "already-active");
      await response(request("DELETE", grantPath, player), 204);
      if (mode === "expired") clock.mockReturnValue(time + 24 * 60 * 60 * 1000 + 1);
      await grant(player, "initial");
      await grant(player, "already-active");
      expect(coach.current(player.id)).toBeUndefined();
      await grant(player, "fresh");
      expect(coach.current(player.id)).toBeDefined();
    } finally {
      clock.mockRestore();
    }
  });

  it("withdraws consent after exhausting the activity write budget", async () => {
    await start(undefined, 1, 1);
    await grant(player);
    await error(request("PUT", grantPath, player, consent), 429, "RATE_LIMITED");
    await response(request("DELETE", grantPath, player), 204);
    expect(coach.current(player.id)).toBeUndefined();
  });

  it("deletes a clip even when the receipt cache is full", async () => {
    await start(undefined, 30, 1);
    await grant(player);
    const clip = await upload(player, false);
    await response(request("DELETE", "/ai-coach/clips/" + clip.id, player), 204);
    await error(request("POST", jobsPath, player, { uploadId: clip.id }), 404, "CLIP_UPLOAD_NOT_FOUND");
  });

  it("presigns, verifies completion, admits once, polls safe output, and invalidates playback on withdrawal", async () => {
    await start();
    await grant(player);
    await grant(other);
    const clip = await upload(player, false);
    await error(request("POST", jobsPath, other, { uploadId: clip.id }), 404, "CLIP_UPLOAD_NOT_FOUND");
    await error(request("POST", jobsPath, player, { uploadId: clip.id }, "job"), 409, "CLIP_UPLOAD_INCOMPLETE");
    expect(coach.completeUpload(clip.uploadUrl, { ...measurement, sizeBytes: 10 })).toBe(false);
    expect(coach.completeUpload(clip.uploadUrl, measurement)).toBe(true);
    const job = await admit(player, clip.id, "job");
    expect(await admit(player, clip.id, "job")).toBe(job);
    expect(await admit(player, clip.id)).toBe(job);
    await error(request("GET", job, other), 404, "AI_COACH_JOB_NOT_FOUND");
    await error(request("GET", job + "/feedback", other), 404, "AI_COACH_JOB_NOT_FOUND");
    await vi.waitFor(async () => {
      expect(await json(request("GET", job, player), 200)).toMatchObject({ status: "succeeded", failureCode: null });
    });
    const feedback = await json(request("GET", job + "/feedback", player), 200);
    expect(feedback).toMatchObject({ summary: expect.any(String), recommendations: [expect.any(String)], hud: { durationMs: 2000 } });
    expect(feedback.hud.frames.map((frame: { offsetMs: number }) => frame.offsetMs)).toEqual([200, 700, 1100]);
    expect(feedback.playbackUrl).toMatch(`${origin}/api/v1/ai-coach/clips/${clip.id}/playback?grant=`);
    await response(request("DELETE", grantPath, player), 204);
    await error(request("GET", job + "/feedback", player), 404, "AI_COACH_JOB_NOT_FOUND");
    await grant(player);
    await error(request("GET", job + "/feedback", player), 404, "AI_COACH_JOB_NOT_FOUND");
    await error(request("POST", jobsPath, player, { uploadId: clip.id }, "job"), 404, "CLIP_UPLOAD_NOT_FOUND");
    const clipUrl = "/ai-coach/clips/" + clip.id;
    await error(request("DELETE", clipUrl, other), 404, "CLIP_UPLOAD_NOT_FOUND");
    await response(request("DELETE", clipUrl, player, undefined, "delete"), 204);
    await response(request("DELETE", clipUrl, player, undefined, "delete"), 204);
    await error(request("GET", job, player), 404, "AI_COACH_JOB_NOT_FOUND");
  });

  it("fences in-flight result publication and deleted jobs even after a new consent grant", async () => {
    let enter!: () => void;
    let exit!: (result: Awaited<ReturnType<ClipProvider["analyze"]>>) => void;
    let abort!: (error: Error) => void;
    const providerEntered = new Promise<void>((resolve) => { enter = resolve; });
    const providerExit = new Promise<Awaited<ReturnType<ClipProvider["analyze"]>>>((resolve, reject) => {
      exit = resolve;
      abort = reject;
    });
    await start({ mode: "mock", analyze: () => {
      enter();
      return providerExit;
    } });
    try {
      await grant(player);
      const clip = await upload(player);
      const pendingClip = await upload(player, false);
      const job = await admit(player, clip.id);
      await providerEntered;
      await error(request("GET", job + "/feedback", player), 409, "AI_COACH_FEEDBACK_UNAVAILABLE");
      await response(request("DELETE", grantPath, player), 204);
      expect(coach.completeUpload(pendingClip.uploadUrl, measurement)).toBe(false);
      await grant(player);
      exit({
        result: "malformed provider output",
        usage: { inputTokens: 0, outputTokens: 0, modelCostMicroUsd: 0, videoCostMicroUsd: 0 },
      });
      await error(request("GET", job, player), 404, "AI_COACH_JOB_NOT_FOUND");
      terms = undefined;
      auth.setAgeScreening(player.id, new Date(), true);
      await error(request("GET", job, player), 404, "AI_COACH_JOB_NOT_FOUND");
      await error(request("DELETE", job, other), 404, "AI_COACH_JOB_NOT_FOUND");
      await error(request("DELETE", job, player), 404, "AI_COACH_JOB_NOT_FOUND");
      await error(request("GET", job, player), 404, "AI_COACH_JOB_NOT_FOUND");
    } finally {
      abort(new Error("test finished"));
    }
  });

  it("analyzes short uploads with in-bounds markers and never readmits a deleted job", async () => {
    await start();
    await grant(player);
    const tooShort = await upload(player, false);
    expect(coach.completeUpload(tooShort.uploadUrl, { ...measurement, durationMs: 2 })).toBe(true);
    await error(request("POST", jobsPath, player, { uploadId: tooShort.id }), 422, "CLIP_INVALID");
    const clip = await upload(player, false);
    expect(coach.completeUpload(clip.uploadUrl, { ...measurement, durationMs: 800 })).toBe(true);
    const job = await admit(player, clip.id);
    await vi.waitFor(async () => {
      expect(await json(request("GET", job, player), 200)).toMatchObject({ status: "succeeded" });
    });
    const { hud } = await json(request("GET", job + "/feedback", player), 200);
    expect(hud.markers.map(({ offsetMs }: { offsetMs: number }) => offsetMs)).toEqual([0, 399, 799]);
    await response(request("DELETE", job, player), 204);
    await error(request("POST", jobsPath, player, { uploadId: clip.id }), 409, "CLIP_UPLOAD_CONSUMED");
  });

  it("rejects out-of-bounds HUD points before publishing feedback", async () => {
    await start({
      mode: "mock", async analyze() {
        return {
          usage: { inputTokens: 0, outputTokens: 0, modelCostMicroUsd: 0, videoCostMicroUsd: 0 },
          result: JSON.stringify({ feedback: ["early_turn"], strokes: [{
            type: "forehand", phases: [
              { name: "unit_turn", atMs: 200 }, { name: "contact", atMs: 700 }, { name: "follow_through", atMs: 1100 },
            ],
            angles: { shoulderRotationDeg: 90, hipTurnDeg: 45, kneeBendDeg: 30 },
            contactPointHeightCm: 95, racketHeadSpeedKph: 100,
            swingPath: [{ atMs: 200, x: 0.2, y: 1.4 }, { atMs: 700, x: 0.5, y: 0.5 }],
          }] }),
        };
      },
    });
    await grant(player);
    const clip = await upload(player);
    const job = await admit(player, clip.id);
    await vi.waitFor(async () => {
      expect(await json(request("GET", job, player), 200)).toMatchObject({ status: "failed", failureCode: "ANALYSIS_FAILED" });
    });
    await error(request("GET", job + "/feedback", player), 409, "AI_COACH_FEEDBACK_UNAVAILABLE");
  });

  it.each([
    ["quota", 429, "AI_COACH_QUOTA_EXHAUSTED"],
    ["user", 429, "AI_COACH_USER_SPEND_CAP"],
    ["daily", 503, "AI_COACH_CAPACITY_UNAVAILABLE"],
    ["monthly", 503, "AI_COACH_CAPACITY_UNAVAILABLE"],
  ] as const)("maps %s limits without caching the rejection", async (limit, status, code) => {
    await start();
    await grant(player);
    const clip = await upload(player);
    const normal = structuredClone(terms!);
    if (limit === "quota") terms!.userAllowance.monthlyAnalyses = 0;
    if (limit === "user") terms!.userAllowance.monthlySpendCapMicroUsd = 1;
    if (limit === "daily") terms!.limits.globalDailyCapMicroUsd = 1;
    if (limit === "monthly") terms!.limits.globalMonthlyCapMicroUsd = 1;
    const reply = await error(request("POST", jobsPath, player, { uploadId: clip.id }, "admit"), status, code);
    if (status === 429) {
      const today = new Date();
      const next = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1);
      expect(Math.abs(Number(reply.headers.get("retry-after")) - Math.ceil((next - Date.now()) / 1000))).toBeLessThanOrEqual(1);
    } else expect(reply.headers.get("retry-after")).toBeNull();
    terms = normal;
    expect(await admit(player, clip.id, "admit")).toMatch(/^\/ai-coach\/jobs\//);
  });
});
