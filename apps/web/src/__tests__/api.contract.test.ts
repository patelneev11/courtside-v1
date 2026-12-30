import { afterEach, expect, it, vi } from "vitest";
import { api, publicCourtActivity, uploadAiCoachClip } from "@/lib/api";

afterEach(() => vi.unstubAllGlobals());

const pagination = { cursor: "a/b?", limit: 20 };
const courtObservation = { openCourts: 1, waitMinutes: 5, surfaceCondition: "dry", courtIssues: [],
  crowdedness: "light", proximityConsent: true, proximity: { lat: 41.95, lng: -87.7 } } as const;
const preferences = { optedIn: false, interestedCourtIds: [], sharePlaystyle: false, shareRating: "none" } as const;
const runInput = { format: "singles", maxPlayers: 2, startsAt: "2027-01-02T12:00:00.000Z", endsAt: "2027-01-02T13:00:00.000Z" } as const;
it.each([
  ["/public-courts/a%2Fb/runs?cursor=a%2Fb%3F&limit=20", () => publicCourtActivity.listRuns("a/b", pagination)],
  ["/public-courts/a%2Fb/matchmaking?runId=c%2Fd&cursor=a%2Fb%3F&limit=20",
    () => publicCourtActivity.findPartners("a/b", { runId: "c/d", ...pagination })],
  ["/public-courts/me/matchmaking-preferences", () => publicCourtActivity.getPreferences()],
])("reads private court activity at %s with cookies", async (path, read) => {
  const fetch = vi.fn().mockResolvedValue(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  await read();
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/v1" + path, { cache: "no-store", credentials: "include" });
});

it.each([
  ["POST", "/a%2Fb/check-ins", () => publicCourtActivity.checkIn("a/b", { ...courtObservation, courtIssues: [] }), courtObservation, true],
  ["POST", "/a%2Fb/runs", () => publicCourtActivity.createRun("a/b", runInput), runInput, true],
  ["POST", "/a%2Fb/runs/c%2Fd/join", () => publicCourtActivity.joinRun("a/b", "c/d"), undefined, true],
  ["DELETE", "/a%2Fb/runs/c%2Fd/join", () => publicCourtActivity.leaveRun("a/b", "c/d"), undefined, false],
  ["PUT", "/me/matchmaking-preferences", () => publicCourtActivity.savePreferences({ ...preferences, interestedCourtIds: [] }), preferences, false],
])("writes court activity with %s %s and session CSRF", async (method, path, write, body, idempotent) => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ csrfToken: "court-csrf" }))
    .mockResolvedValueOnce(method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ myStatus: "waitlisted" }));
  vi.stubGlobal("fetch", fetch);
  const result = await write();
  expect(fetch).toHaveBeenNthCalledWith(1, "/api/v1/auth/session", { cache: "no-store", credentials: "include" });
  expect(fetch).toHaveBeenNthCalledWith(2, "/api/v1/public-courts" + path, {
    method, credentials: "include", body: body ? JSON.stringify(body) : undefined,
    headers: { "X-CSRF-Token": "court-csrf", ...(body && { "Content-Type": "application/json" }),
      ...(idempotent && { "Idempotency-Key": expect.stringMatching(/^[a-f0-9-]{36}$/) }) },
  });
  if (method === "POST" && path.endsWith("/join")) expect(result).toEqual({ myStatus: "waitlisted" });
});

it.each([
  ["/sessions?cursor=a%2Fb%3F&limit=20", () => api.sessions(pagination)],
  ["/sessions/a%2Fb", () => api.session("a/b")],
  ["/feed?cursor=a%2Fb%3F&limit=20", () => api.feed(pagination)],
  ["/feed/posts/a%2Fb", () => api.feedPost("a/b")],
  ["/feed/posts/a%2Fb/comments?cursor=a%2Fb%3F&limit=20", () => api.feedComments("a/b", pagination)],
])("reads %s", async (path, run) => {
  const payload = { items: [], nextCursor: "a/b?" };
  const fetch = vi.fn().mockResolvedValue(Response.json(payload));
  vi.stubGlobal("fetch", fetch);
  await expect(run()).resolves.toEqual(payload);
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/v1" + path, { cache: "no-store" });
});

const sessionInput = { startsAt: "2026-12-26T10:00:00Z", endsAt: "2026-12-26T11:00:00Z", distanceMeters: null, caloriesBurned: 0 };
const postInput = { text: "Good rally", visibility: "community" } as const;
const commentInput = { text: "Nice!" };
it.each([
  ["POST", "/sessions", () => api.createSession(sessionInput, "attempt"), sessionInput],
  ["POST", "/feed", () => api.createFeedPost(postInput, "attempt"), postInput],
  ["DELETE", "/feed/posts/a%2Fb", () => api.deleteFeedPost("a/b", "attempt"), undefined],
  ["PUT", "/feed/posts/a%2Fb/kudos", () => api.giveFeedKudos("a/b", "attempt"), undefined],
  ["DELETE", "/feed/posts/a%2Fb/kudos", () => api.removeFeedKudos("a/b", "attempt"), undefined],
  ["POST", "/feed/posts/a%2Fb/comments", () => api.createFeedComment("a/b", commentInput, "attempt"), commentInput],
])("writes %s %s with CSRF and idempotency", async (method, path, run, body) => {
  const payload = { ...body, id: "saved" };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ csrfToken: "token" }))
    .mockResolvedValueOnce(body ? Response.json(payload, { status: 201 }) : new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  await expect(run()).resolves.toEqual(body ? payload : undefined);
  expect(fetch).toHaveBeenNthCalledWith(1, "/api/v1/auth/session", { cache: "no-store" });
  expect(fetch).toHaveBeenNthCalledWith(2, "/api/v1" + path, {
    method,
    headers: { "X-CSRF-Token": "token", "Idempotency-Key": "attempt", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
});

const grant = { id: "upload", uploadUrl: "https://storage.example.test/signed", contentType: "video/mp4", expiresAt: "2099-01-01T00:00:00Z" };
const consent = { policyVersion: "sandbox", video: true, health: true } as const;

it.each([
  ["PUT", "/ai-coach/consent", () => api.grantAiCoachConsent(consent, "attempt"), consent, undefined, 204],
  ["DELETE", "/ai-coach/consent", () => api.revokeAiCoachConsent("attempt"), undefined, undefined, 204],
  ["POST", "/ai-coach/clips/uploads", () => api.createAiCoachClipUpload({ contentType: "video/mp4", sizeBytes: 100 }, "attempt"), { contentType: "video/mp4", sizeBytes: 100 }, grant, 201],
  ["DELETE", "/ai-coach/clips/a%2Fb", () => api.deleteAiCoachClip("a/b", "attempt"), undefined, undefined, 204],
  ["POST", "/ai-coach/jobs", () => api.createAiCoachClipJob({ uploadId: "upload" }, "attempt"), { uploadId: "upload" }, { jobId: "job" }, 202],
  ["DELETE", "/ai-coach/jobs/a%2Fb", () => api.deleteAiCoachClipJob("a/b", "attempt"), undefined, undefined, 204],
] as const)("writes AI Coach %s %s with the session CSRF and caller's key", async (method, path, run, body, result, status) => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ csrfToken: "token" }))
    .mockResolvedValueOnce(result ? Response.json(result, { status }) : new Response(null, { status }));
  vi.stubGlobal("fetch", fetch);
  await expect(run()).resolves.toEqual(result);
  expect(fetch).toHaveBeenNthCalledWith(1, "/api/v1/auth/session", { cache: "no-store" });
  expect(fetch).toHaveBeenNthCalledWith(2, "/api/v1" + path, {
    method, headers: { "X-CSRF-Token": "token", "Idempotency-Key": "attempt", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
});

it.each([
  ["", () => api.getAiCoachClipJob("a/b")],
] as const)("reads the private job%s without caching", async (suffix, run) => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ id: "a/b" }));
  vi.stubGlobal("fetch", fetch);
  await expect(run()).resolves.toEqual({ id: "a/b" });
  expect(fetch).toHaveBeenCalledWith(`/api/v1/ai-coach/jobs/a%2Fb${suffix}`, { cache: "no-store" });
});

const feedback = {
  jobId: "a/b", summary: "Rotate earlier.", recommendations: [],
  playbackUrl: "/api/v1/ai-coach/clips/clip/playback?grant=test", playbackExpiresAt: "2099-01-01T00:00:00Z",
  hud: { durationMs: 1500, frames: [], markers: [] },
};
const unavailable = { measurementStatus: "unavailable", value: null };
const cvHud = {
  ...feedback.hud, schemaVersion: "cv_v1",
  videoMetadata: { durationMs: 1500, fps: 24, width: 1280, height: 720, frameCount: 2, supportsByteRanges: true },
  poseFrames: [
    { frameIndex: 0, timestampMs: 0, landmarks: [] },
    { frameIndex: 1, timestampMs: 38.5, landmarks: [{ name: "left_wrist", x: 0.3, y: 0.4, confidence: 0.9 }] },
  ],
  strokePhases: [{ phase: "trophy", frameIndex: 1, timestampMs: 38.5, confidence: 0.8 }],
  biomechanics: {
    hipRotationDeg: { measurementStatus: "measured", value: -5, frameIndex: 1 },
    shoulderRotationDeg: unavailable, kneeBendDeg: unavailable, elbowExtensionDeg: unavailable,
    contactPointHeightM: unavailable, tossOffsetM: unavailable, racketHeadSpeedMps: unavailable,
    kineticChainTiming: { measurementStatus: "measured", value: [{ segment: "hips", timestampMs: 30.75 }] },
  },
};

it.each([feedback.hud, cvHud])("parses private clip feedback without caching ($schemaVersion)", async (hud) => {
  const payload = { ...feedback, hud };
  const fetch = vi.fn().mockResolvedValue(Response.json(payload));
  vi.stubGlobal("fetch", fetch);
  await expect(api.getAiCoachClipFeedback("a/b")).resolves.toEqual(payload);
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/v1/ai-coach/jobs/a%2Fb/feedback", { cache: "no-store" });
});

it.each([
  { playbackUrl: "http://media.example.test/clip" },
  { playbackUrl: "https://media.example.test.evil.test/clip" },
  { playbackUrl: "https://sample.invalid/clip" },
  { playbackUrl: "//courtside.invalid/api/v1/ai-coach/clips/clip/playback" },
  { playbackExpiresAt: "not a date" },
  { playbackExpiresAt: "2000-01-01T00:00:00Z" },
])("rejects unsafe playback in otherwise valid feedback (%j)", async (grant) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...feedback, ...grant })));
  await expect(api.getAiCoachClipFeedback("clip")).rejects.toThrow("Invalid clip playback grant");
});

it("renews playback separately on the documented clip route, accepting the configured HTTPS origin", async () => {
  vi.stubEnv("NEXT_PUBLIC_AI_COACH_MEDIA_ORIGIN", "https://media.example.test");
  const grant = { playbackUrl: "https://media.example.test/clip", expiresAt: feedback.playbackExpiresAt };
  try {
    const fetch = vi.fn().mockResolvedValue(Response.json({ ...grant, supportsByteRanges: true, contentType: "video/mp4",
      byteLength: 1000, durationMs: 1500 }));
    vi.stubGlobal("fetch", fetch);
    await expect(api.renewAiCoachClipPlayback("clip")).resolves.toEqual(grant);
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/v1/ai-coach/clips/clip/playback", { cache: "no-store" });
  } finally { vi.unstubAllEnvs(); }
});

it("bounds feedback text, recommendation count and length, and legacy joint labels", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    ...feedback, summary: "s".repeat(2001), recommendations: Array(9).fill("d".repeat(401)),
    hud: { ...feedback.hud, frames: [{ offsetMs: 0, points: [], racketHeadSpeedMps: null,
      angles: [{ joint: "j".repeat(1000), degrees: 45 }] }] },
  })));
  const parsed = await api.getAiCoachClipFeedback("clip");
  expect(parsed.summary).toHaveLength(2000);
  expect(parsed.recommendations).toEqual(Array(8).fill("d".repeat(400)));
  expect(parsed.hud.frames[0].angles[0].joint).toHaveLength(64);
});

it.each([
  { ...cvHud, poseFrames: [] },
  { ...cvHud, strokePhases: [{ ...cvHud.strokePhases[0], timestampMs: 10 }] },
  { ...cvHud, biomechanics: { ...cvHud.biomechanics, hipRotationDeg: { ...unavailable, value: 90 } } },
  { ...cvHud, schemaVersion: "cv_v2" },
])("rejects malformed or unsupported CV HUDs instead of downgrading to legacy", async (hud) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...feedback, hud })));
  await expect(api.getAiCoachClipFeedback("a/b")).rejects.toThrow("Invalid clip HUD");
});

it.each(["AI_COACH_QUOTA_EXHAUSTED", "AI_COACH_USER_SPEND_CAP", "RATE_LIMITED"])("preserves the 429 code %s and Retry-After", async (code) => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ csrfToken: "token" }))
    .mockResolvedValueOnce(Response.json({ error: { code } }, { status: 429, headers: { "Retry-After": "3600" } }));
  vi.stubGlobal("fetch", fetch);
  await expect(api.createAiCoachClipJob({ uploadId: "upload" }, "attempt")).rejects.toMatchObject({ code, status: 429, retryAfter: "3600" });
});

it("uploads bytes to the HTTPS grant without credentials, reports known lengths and aborts", async () => {
  class FakeXhr {
    withCredentials = true;
    open = vi.fn();
    send = vi.fn();
    setRequestHeader = vi.fn();
    onabort?: () => void;
    onloadend?: () => void;
    upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
    abort = vi.fn(() => { this.onabort?.(); this.onloadend?.(); });
  }
  const xhr = new FakeXhr();
  const createXhr = vi.fn(function () { return xhr; });
  vi.stubGlobal("XMLHttpRequest", createXhr);
  const controller = new AbortController();
  const progress = vi.fn();
  const clip = new Blob(["clip"]);
  await expect(uploadAiCoachClip({ ...grant, uploadUrl: "http://storage.example.test" }, clip, controller.signal, progress)).rejects.toThrow("Invalid clip upload URL");
  expect(createXhr).not.toHaveBeenCalled();
  const upload = uploadAiCoachClip(grant, clip, controller.signal, progress);
  expect(xhr.open).toHaveBeenCalledWith("PUT", grant.uploadUrl);
  expect(xhr.withCredentials).toBe(false);
  expect(xhr.setRequestHeader.mock.calls).toEqual([["Content-Type", grant.contentType]]);
  expect(xhr.send).toHaveBeenCalledWith(clip);
  xhr.upload.onprogress?.({ lengthComputable: false, loaded: 1, total: 4 });
  expect(progress).not.toHaveBeenCalled();
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 2, total: 4 });
  expect(progress).toHaveBeenCalledWith(50);
  controller.abort();
  expect(xhr.abort).toHaveBeenCalledOnce();
  await expect(upload).rejects.toMatchObject({ name: "AbortError" });
});

it("forwards only the contracted filters and preserves an opaque cursor", async () => {
  const payload = { items: [], nextCursor: "a/b?" };
  const fetch = vi.fn().mockResolvedValue(Response.json(payload));
  vi.stubGlobal("fetch", fetch);
  await expect(api.coachAvailability("c/1", { startsAt: "2026-12-26T10:00:00+00:00", endsAt: "2026-12-27T00:00:00Z", cursor: "x/y", limit: 20 })).resolves.toEqual(payload);
  expect(fetch).toHaveBeenCalledWith(
    "/api/v1/coaches/c%2F1/availability?startsAt=2026-12-26T10%3A00%3A00%2B00%3A00&endsAt=2026-12-27T00%3A00%3A00Z&cursor=x%2Fy&limit=20",
    { cache: "no-store" },
  );
});

it.each([
  ["/bookings", () => api.createBooking({ kind: "court", clubId: "club", slotRef: "abc" }, "attempt"), { kind: "court", clubId: "club", slotRef: "abc" }],
  ["/classes/join-by-code", () => api.joinClassByCode("ACE", "attempt"), { code: "ACE" }],
  ["/bookings/id/cancel", () => api.cancelBooking("id", "attempt"), undefined],
])("sends session CSRF and the caller's idempotency key to %s", async (path, run, body) => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ csrfToken: "token" })).mockResolvedValueOnce(Response.json({ status: "pending" }));
  vi.stubGlobal("fetch", fetch);
  await expect(run()).resolves.toEqual({ status: "pending" });
  expect(fetch).toHaveBeenNthCalledWith(1, "/api/v1/auth/session", { cache: "no-store" });
  expect(fetch).toHaveBeenNthCalledWith(2, "/api/v1" + path, {
    method: "POST",
    headers: { "X-CSRF-Token": "token", "Idempotency-Key": "attempt", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
});

it("does not issue a mutation if CSRF fails and keeps the server error code", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 }));
  vi.stubGlobal("fetch", fetch);
  await expect(api.savePlayer({ displayName: "Ace" })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  expect(fetch).toHaveBeenCalledOnce();
});

it("handles a bodyless logout response", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ csrfToken: "token" })).mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  await expect(api.logout()).resolves.toBeUndefined();
  expect(fetch).toHaveBeenNthCalledWith(1, "/api/v1/auth/session", { cache: "no-store" });
  expect(fetch).toHaveBeenNthCalledWith(2, "/api/v1/auth/logout", { method: "POST", headers: { "X-CSRF-Token": "token" }, body: undefined });
});

it("does not write without a cookie session CSRF token", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ csrfToken: null }));
  vi.stubGlobal("fetch", fetch);
  await expect(api.savePlayer({ displayName: "Ace" })).rejects.toMatchObject({ code: "CSRF_INVALID" });
  expect(fetch).toHaveBeenCalledOnce();
});

it("preserves Retry-After even when a booking rate limit has no JSON error envelope", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ csrfToken: "session-token" }))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "30" } }));
  vi.stubGlobal("fetch", fetch);
  await expect(api.createBooking({ kind: "class", classId: "class" }, "attempt"))
    .rejects.toMatchObject({ code: "RATE_LIMITED", status: 429, retryAfter: "30" });
});

const pageQuery = { cursor: "next/page?+=", limit: 17 };
const expectedPageQuery = "cursor=next%2Fpage%3F%2B%3D&limit=17";

it.each([
  ["/play", () => api.play()],
  ["/leagues", () => api.leagues()],
  [`/leagues?city=San+Jos%C3%A9&state=CA&${expectedPageQuery}`, () => api.leagues({ city: "San José", state: "CA", ...pageQuery })],
  [`/leagues/l%2F1/divisions?${expectedPageQuery}`, () => api.leagueDivisions("l/1", pageQuery)],
  [`/leagues/l%2F1/divisions/d%3F1/standings?${expectedPageQuery}`, () => api.divisionStandings("l/1", "d?1", pageQuery)],
  ["/leagues/l%2F1/enrollments/e%3F1", () => api.leagueEnrollment("l/1", "e?1")],
  [`/matches?${expectedPageQuery}`, () => api.matches(pageQuery)],
  ["/matches/m%2F1", () => api.match("m/1")],
  [`/gauntlet/runs?${expectedPageQuery}`, () => api.gauntletRuns(pageQuery)],
  ["/gauntlet/runs/r%2F1", () => api.gauntletRun("r/1")],
  [`/profiles/player/me/rating-history?${expectedPageQuery}`, () => api.ratingHistory(pageQuery)],
  [`/leaderboards?city=San+Jos%C3%A9&state=CA&${expectedPageQuery}`, () => api.leaderboards({ city: "San José", state: "CA", ...pageQuery })],
  ["/leaderboards?clubId=club", () => api.leaderboards({ clubId: "club" })],
  [`/leaderboards?clubId=club&courtName=Court+%231&${expectedPageQuery}`, () => api.leaderboards({ clubId: "club", courtName: "Court #1", ...pageQuery })],
  ["/leaderboards/me/visibility", () => api.leaderboardVisibility()],
])("requests GET %s with the contracted query and path", async (path, run) => {
  const fetch = vi.fn().mockResolvedValue(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  await run();
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/v1" + path, { cache: "no-store" });
});

const schedule = { startsAt: "2026-12-26T11:00:00Z", endsAt: "2026-12-26T12:00:00Z", bookingId: "booking" };
const acceptance = { proposalId: "proposal" };
const score = { sets: [{ playerAGames: 6, playerBGames: 2 }, { playerAGames: 6, playerBGames: 4 }] };
const visibility = { visible: false };

it.each([
  ["POST", "/leagues/l%2F1/enrollments", 201, apiKey => api.createLeagueEnrollment("l/1", apiKey), undefined],
  ["POST", "/matches/m%2F1/schedule", 200, apiKey => api.proposeMatchSchedule("m/1", schedule, apiKey), schedule],
  ["POST", "/matches/m%2F1/schedule/accept", 200, apiKey => api.acceptMatchSchedule("m/1", acceptance, apiKey), acceptance],
  ["POST", "/matches/m%2F1/score-reports", 200, apiKey => api.reportMatchScore("m/1", score, apiKey), score],
  ["POST", "/gauntlet/runs", 201, apiKey => api.createGauntletRun(apiKey), undefined],
  ["POST", "/gauntlet/runs/r%2F1/cancel", 200, apiKey => api.cancelGauntletRun("r/1", apiKey), undefined],
  ["PUT", "/leaderboards/me/visibility", 200, apiKey => api.setLeaderboardVisibility(visibility, apiKey), visibility],
] satisfies [string, string, number, (key: () => string) => Promise<unknown>, object | undefined][])(
  "sends CSRF, the idempotency key, and the contracted body for %s %s", async (method, path, status, run, body) => {
    const result = { status: "accepted" };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ csrfToken: "token" }))
      .mockResolvedValueOnce(Response.json(result, { status }));
    vi.stubGlobal("fetch", fetch);
    const key = vi.fn(() => "play-attempt");

    await expect(run(key)).resolves.toEqual(result);
    expect(key).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenNthCalledWith(1, "/api/v1/auth/session", { cache: "no-store" });
    expect(fetch).toHaveBeenNthCalledWith(2, "/api/v1" + path, {
      method,
      headers: { "X-CSRF-Token": "token", "Idempotency-Key": "play-attempt", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  },
);

it("leaves the Play write key untouched when the session request fails", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 }));
  vi.stubGlobal("fetch", fetch);
  const key = vi.fn(() => "play-attempt");
  await expect(api.createGauntletRun(key)).rejects.toMatchObject({ code: "UNAUTHENTICATED", status: 401 });
  expect(key).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/v1/auth/session", { cache: "no-store" });
});
