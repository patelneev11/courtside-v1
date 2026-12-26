import { afterEach, expect, it, vi } from "vitest";
import { api } from "@/lib/api";

afterEach(() => vi.unstubAllGlobals());

const pagination = { cursor: "a/b?", limit: 20 };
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
