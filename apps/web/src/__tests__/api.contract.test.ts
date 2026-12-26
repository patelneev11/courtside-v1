import { afterEach, expect, it, vi } from "vitest";
import { api } from "@/lib/api";

afterEach(() => vi.unstubAllGlobals());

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
