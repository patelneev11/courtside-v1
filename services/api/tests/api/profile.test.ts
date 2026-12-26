import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiServer } from "../../src/app.js";
import { sessionCookieName, sessionCsrfToken } from "../../src/auth/session.js";
import { createClient } from "../../src/client/generated.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";
import { coachProfileInput } from "../../src/schemas/profile.js";

const origin = "https://api.example.test";
let store: MemoryAuthStore;
let server: Server;
let base: string;

beforeEach(async () => {
  store = new MemoryAuthStore();
  server = createApiServer({ store, origin, authSecret: randomBytes(32).toString("base64url") });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  base = `http://127.0.0.1:${address.port}/api/v1`;
});

afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function fixture(role: "player" | "coach", isMinor = false, screened = true) {
  const account = await store.register({
    role, isMinor, name: "Initial", email: `${randomUUID()}@example.test`, passwordHash: "fixture",
    ...(!screened ? { ageScreenedAt: null } : {}),
  });
  const token = randomBytes(32).toString("base64url");
  await store.createSession({ sessionToken: token, userId: account.id, expires: new Date(Date.now() + 60_000) });
  return { id: account.id, token, headers: { authorization: `Bearer ${token}` } };
}

function request(path: string, headers?: HeadersInit, method = "GET", body?: unknown) {
  return fetch(base + path, {
    method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
}

async function error(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
}

describe("Phase 2 profiles", () => {
  it("patches only editable account fields and requires CSRF for cookie writes", async () => {
    const { headers, token } = await fixture("player");
    await error(await request("/me", undefined, "PATCH", {}), 401, "UNAUTHENTICATED");
    await error(await request("/me", headers, "PATCH", { image: "http://example.test/a" }), 400, "VALIDATION_ERROR");
    await error(await request("/me", headers, "PATCH", { isMinor: true }), 400, "VALIDATION_ERROR");
    const cookie = `${sessionCookieName}=${token}`;
    await error(await request("/me", { cookie, origin }, "PATCH", { name: null }), 403, "CSRF_INVALID");
    const patched = await request("/me", { cookie, origin, "x-csrf-token": sessionCsrfToken(token) }, "PATCH", {
      image: "https://example.test/a",
    });
    expect(patched.status).toBe(200);
    expect(patched.headers.get("cache-control")).toBe("no-store");
    expect(await patched.json()).toMatchObject({ name: "Initial", image: "https://example.test/a" });
    const cleared = await (await request("/me", headers, "PATCH", { name: null })).json();
    expect(cleared).toMatchObject({ name: null, image: "https://example.test/a" });
    expect(cleared).not.toHaveProperty("ageScreenedAt");
    expect(await (await request("/me", headers, "PATCH", {})).json()).toEqual(cleared);
  });

  it("creates and replaces player profiles without accepting later rating seeds", async () => {
    const player = await fixture("player");
    const coach = await fixture("coach");
    const path = "/profiles/player/me";
    await error(await request(path, coach.headers, "PUT", {}), 403, "FORBIDDEN");
    await error(await request(path, player.headers), 404, "PROFILE_NOT_FOUND");
    await error(await request(path, player.headers, "PUT", { selfReportedUtr: 14.001 }), 400, "VALIDATION_ERROR");
    await error(await request(path, player.headers, "PUT", { selfReportedNtrp: 7.1 }), 400, "VALIDATION_ERROR");
    const created = await request(path, player.headers, "PUT", {
      provisionalSkillBand: "3.0", selfReportedUtr: 12.31, selfReportedNtrp: 4.1, homeRadiusMiles: null,
    });
    expect(created.status).toBe(201);
    const profile = await created.json();
    expect(profile).toMatchObject({
      userId: player.id, selfReportedUtr: 12.31, selfReportedNtrp: 4.1, homeRadiusMiles: null,
      courtsideRating: 1300, ratingConfidence: "provisional", subscriptionTier: "qualis",
    });
    expect(profile).not.toHaveProperty("provisionalSkillBand");
    await error(await request(path, player.headers, "PUT", { provisionalSkillBand: "4.5" }), 409, "PROFILE_ALREADY_INITIALIZED");
    const replaced = await request(path, player.headers, "PUT", {});
    expect(replaced.status).toBe(200);
    expect(await replaced.json()).toMatchObject({
      selfReportedUtr: null, selfReportedNtrp: null, homeRadiusMiles: 15, courtsideRating: 1300, createdAt: profile.createdAt,
    });
    expect(await (await request(path, player.headers)).json()).toMatchObject({ courtsideRating: 1300 });
  });

  it("publishes only screened adult coaches and returns safe, paged discovery projections", async () => {
    const player = await fixture("player");
    const adult = await fixture("coach");
    const other = await fixture("coach");
    const minor = await fixture("coach", true);
    const unscreened = await fixture("coach", false, false);
    const path = "/profiles/coach/me";
    await error(await request(path, player.headers), 403, "FORBIDDEN");
    await error(await request(path, adult.headers), 404, "PROFILE_NOT_FOUND");
    await error(await request(path, minor.headers, "PUT", { isPublic: true }), 403, "MINOR_COACH_PUBLICATION_FORBIDDEN");
    await error(await request(path, unscreened.headers, "PUT", { isPublic: true }), 403, "AGE_INELIGIBLE");
    for (const legacy of [minor, unscreened]) {
      await store.putCoachProfile(legacy.id, coachProfileInput.parse({ isPublic: true, homeCity: "Austin", homeState: "TX" }));
    }
    const draft = await request(path, adult.headers, "PUT", {});
    expect(draft.status).toBe(201);
    expect(await draft.json()).toMatchObject({ isPublic: false, certifications: [] });
    await error(await request(`/coaches/${adult.id}`, player.headers), 404, "COACH_NOT_FOUND");
    for (const coach of [adult, other]) {
      const published = await request(path, coach.headers, "PUT", { isPublic: true, homeCity: "Austin", homeState: "TX" });
      expect(published.status).toBe(coach === adult ? 200 : 201);
      expect(await (await request(path, coach.headers)).json()).toMatchObject({ isPublic: true });
    }
    await error(await request("/coaches"), 401, "UNAUTHENTICATED");
    await error(await request("/coaches?limit=0", player.headers), 400, "VALIDATION_ERROR");
    const search = "/coaches?city=Austin&state=TX&limit=1";
    const first = await (await request(search, player.headers)).json();
    const second = await (await request(`${search}&cursor=${first.nextCursor}`, player.headers)).json();
    expect(first.items).toHaveLength(1);
    expect(second).toMatchObject({ items: [expect.any(Object)], nextCursor: null });
    await error(await request(`/coaches?city=Dallas&cursor=${first.nextCursor}`, player.headers), 400, "VALIDATION_ERROR");
    expect([first.items[0].userId, second.items[0].userId].sort()).toEqual([adult.id, other.id].sort());
    expect(await (await request("/coaches?city=Dallas", player.headers)).json()).toEqual({ items: [], nextCursor: null });
    const detail = await (await request(`/coaches/${adult.id}`, player.headers)).json();
    expect(detail).toEqual({
      userId: adult.id, displayName: null, bio: null, certifications: [], playingBackground: null,
      hourlyRateCents: null, homeCity: "Austin", homeState: "TX",
    });
    for (const id of [minor.id, unscreened.id, randomUUID()]) {
      await error(await request(`/coaches/${id}`, player.headers), 404, "COACH_NOT_FOUND");
      await error(await request(`/coaches/${id}/availability?startsAt=2030-01-01T10:00:00Z&endsAt=2030-01-01T11:00:00Z`,
        player.headers), 404, "COACH_NOT_FOUND");
    }
  });

  it("returns only in-window openings and paginates them for a published coach", async () => {
    const coach = await fixture("coach");
    const path = `/coaches/${coach.id}/availability`;
    const window = "?startsAt=2030-01-01T10:00:00Z&endsAt=2030-01-01T12:00:00Z&limit=1";
    await error(await request(path + window, coach.headers), 404, "COACH_NOT_FOUND");
    await request("/profiles/coach/me", coach.headers, "PUT", { isPublic: true });
    await error(await request(path, coach.headers), 400, "VALIDATION_ERROR");
    expect(await (await request(path + window, coach.headers)).json()).toMatchObject({ items: [], nextCursor: null });
    const slots = [10, 11, 12].map((hour) => ({
      slotRef: `opening-${hour}`, startsAt: `2030-01-01T${hour}:00:00Z`, endsAt: `2030-01-01T${hour}:30:00Z`,
      durationMinutes: 30, priceCents: 5000, currency: "USD", bookable: true as const,
    }));
    store.setCoachAvailability(coach.id, { timezone: "America/Chicago", items: slots });
    const first = await (await request(path + window, coach.headers)).json();
    expect(first).toMatchObject({ items: [slots[0]], timezone: "America/Chicago", nextCursor: expect.any(String) });
    const client = createClient(base);
    await expect(client.listCoachAvailability(coach.id, { token: coach.token, query: {
      startsAt: "2030-01-01T10:00:00Z", endsAt: "2030-01-01T12:00:00Z", cursor: first.nextCursor, limit: 1,
    } })).resolves.toEqual({ items: [slots[1]], timezone: "America/Chicago", nextCursor: null });
  });

  it("returns default memberships and projects configured entitlement and billing records", async () => {
    const player = await fixture("player");
    const path = "/me/entitlements";
    await error(await request(path), 401, "UNAUTHENTICATED");
    expect(await (await request(path, player.headers)).json()).toEqual({
      playerMembership: { tier: "qualis", billing: { provider: null, trialEndsAt: null } },
      coachMembership: null, grantedEntitlements: [],
    });
    const billing = { provider: "apple_app_store", trialEndsAt: "2030-01-01T00:00:00Z" } as const;
    store.setEntitlementRecord(player.id, { playerBilling: billing, grantedEntitlements: ["booking.priority"] });
    expect(await (await request(path, player.headers)).json()).toEqual({
      playerMembership: { tier: "qualis", billing }, coachMembership: null, grantedEntitlements: ["booking.priority"],
    });
  });
});
