import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApiServer } from "../../src/app.js";
import { sessionCookieName } from "../../src/auth/session.js";
import { MemoryActivityStore } from "../../src/db/activity-store.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";
import type { PublicCourt, PublicCourtRun, PublicCourtStore } from "../../src/db/public-court-store.js";
import { ApiError } from "../../src/schemas/auth.js";

const origin = "https://api.example.test";
const court: PublicCourt = {
  id: randomUUID(), parkName: "Test park", city: "Chicago", citySlug: "chicago", cityStatus: "active",
  timezone: "America/Chicago", neighborhood: "Test neighborhood", lat: 41.88, lng: -87.63, courtCount: 4,
  surface: "hard", venueType: "outdoor", lit: true, lightsOffLocalTime: null, access: "free_walk_up",
  amenities: { restrooms: null, water: null, practiceWall: null, parking: null },
  maxGroupRunPlayers: 6, sourceUrl: "https://example.test", verifiedAt: "2026-01-01T00:00:00Z", liveStatus: null,
};
const runId = randomUUID();
const path = `/public-courts/${court.id}`;
const joinPath = `${path}/runs/${runId}/join`;
const observation = { openCourts: 1, waitMinutes: 5, surfaceCondition: "dry", courtIssues: [], crowdedness: "light" };
const checkIn = { ...observation, proximityConsent: true, proximity: { lat: 41.88, lng: -87.63 } };
const timeInput = () => ({
  startsAt: new Date(Date.now() + 3_600_000).toISOString(),
  endsAt: new Date(Date.now() + 7_200_000).toISOString(),
});
let server: Server;
let base: string;
let auth: MemoryAuthStore;
let closed: boolean;
let joined: Set<string>;
let waiting: string[];
const run = (actorId: string): PublicCourtRun => ({
  ...timeInput(), id: runId, courtId: court.id, format: "singles", maxPlayers: 2,
  joinedCount: joined.size, waitlistCount: waiting.length, status: joined.size === 2 ? "full" : "open",
  ...(waiting.includes(actorId) ? { myStatus: "waitlisted", waitlistPosition: waiting.indexOf(actorId) + 1 }
    : { myStatus: joined.has(actorId) ? "joined" : "not_joined" }),
});
const city = { citySlug: "chicago", city: "Chicago", state: "IL", cityStatus: "active", timezone: court.timezone } as const;
const planned = { ...city, citySlug: "san-francisco", city: "San Francisco", state: "CA", cityStatus: "planned" } as const;
const store = {
  listCities: vi.fn(() => [city, planned]),
  getCity: (slug: string) => [city, planned].find((entry) => entry.citySlug === slug),
  listCourts: vi.fn(() => [court]),
  getCourt: (id: string) => id === court.id ? court : undefined,
  createCheckIn: vi.fn<PublicCourtStore["createCheckIn"]>((courtId, _actorId, { note, ...input }, now) => ({
    checkIn: { id: randomUUID(), courtId, note, ...input, createdAt: new Date(now).toISOString() },
    liveStatus: {
      ...input, checkInCountLast60m: 1, lastCheckInAt: new Date(Math.floor(now / 900_000) * 900_000).toISOString(), isStale: false,
    },
  })),
  listRuns: vi.fn<PublicCourtStore["listRuns"]>((_courtId, actorId) => [run(actorId)]),
  getRun: vi.fn<PublicCourtStore["getRun"]>((courtId, id, actorId) =>
    courtId === court.id && id === runId ? { run: run(actorId), isClosed: closed } : undefined),
  createRun: vi.fn<PublicCourtStore["createRun"]>((_courtId, actorId) => {
    joined.add(actorId);
    return run(actorId);
  }),
  joinRun: vi.fn<PublicCourtStore["joinRun"]>((_courtId, id, actorId) => {
    if (id !== runId) throw new ApiError("PUBLIC_COURT_RUN_NOT_FOUND");
    if (closed) throw new ApiError("PUBLIC_COURT_RUN_CLOSED");
    if (!joined.has(actorId) && !waiting.includes(actorId)) {
      if (joined.size < 2) joined.add(actorId);
      else waiting.push(actorId);
    }
    return run(actorId);
  }),
  leaveRun: vi.fn<PublicCourtStore["leaveRun"]>((_courtId, _id, actorId) => {
    waiting = waiting.filter((id) => id !== actorId);
    if (joined.delete(actorId) && waiting.length) joined.add(waiting.shift()!);
  }),
  getMatchmakingPreferences: vi.fn<PublicCourtStore["getMatchmakingPreferences"]>(() => ({
    optedIn: false, interestedCourtIds: [], sharePlaystyle: false, shareRating: "none",
  })),
  setMatchmakingPreferences: vi.fn<PublicCourtStore["setMatchmakingPreferences"]>((_actor, input) => input),
} satisfies PublicCourtStore;
const findPartners = vi.fn(() => ({ items: [], nextCursor: null }));

beforeEach(async () => {
  vi.clearAllMocks();
  closed = false;
  joined = new Set(["host"]);
  waiting = [];
  auth = new MemoryAuthStore();
  server = createApiServer({
    store: auth, origin, authSecret: randomBytes(32).toString("base64url"),
    publicCourts: { store, receipts: new MemoryActivityStore(), competition: { findPartners } },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  base = `http://127.0.0.1:${address.port}/api/v1`;
});

afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function player({ isMinor = false, screened = true, role = "player" }: {
  isMinor?: boolean; screened?: boolean; role?: "player" | "coach";
} = {}) {
  const account = await auth.register({
    name: null, email: `${randomUUID()}@example.test`, passwordHash: "fixture", role, isMinor,
    ...(!screened && { ageScreenedAt: null }),
  });
  const token = randomBytes(32).toString("base64url");
  await auth.createSession({ userId: account.id, sessionToken: token, expires: new Date(Date.now() + 60_000) });
  return { id: account.id, authorization: `Bearer ${token}`, cookie: `${sessionCookieName}=${token}` };
}

function request(target: string, method = "GET", headers: Record<string, string> = {}, body?: unknown, key = randomUUID()) {
  return fetch(base + target, {
    method, headers: { "content-type": "application/json", "idempotency-key": key, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function error(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
}

it("lists public cities and Chicago courts, keeps empty data empty, and validates filters", async () => {
  expect(await (await request("/public-courts/cities")).json()).toEqual({ items: [city, planned], nextCursor: null });
  expect(await (await request("/public-courts?city=Chicago&surface=hard&venueType=outdoor&lit=true")).json())
    .toEqual({ items: [court], nextCursor: null });
  expect(store.listCourts).toHaveBeenCalledWith(expect.objectContaining({
    citySlug: "chicago", surface: "hard", venueType: "outdoor", lit: true,
  }), expect.any(Number));
  expect(await (await request("/public-courts?city=san-francisco")).json()).toEqual({ items: [], nextCursor: null });
  expect(await (await request(path)).json()).toEqual(court);
  await error(await request("/public-courts?city=unknown"), 404, "PUBLIC_COURT_CITY_NOT_FOUND");
  await error(await request("/public-courts?lat=41.88"), 400, "VALIDATION_ERROR");
  await error(await request("/public-courts?courtCount=4"), 400, "VALIDATION_ERROR");
});

it("requires a screened adult player, correct CSRF for cookies, consent and coarse proximity for check-ins", async () => {
  const target = `${path}/check-ins`;
  await error(await request(target, "POST", {}, checkIn), 401, "UNAUTHENTICATED");
  await error(await request(target, "POST", await player({ isMinor: true }), checkIn), 403, "AGE_INELIGIBLE");
  await error(await request(target, "POST", await player({ screened: false }), checkIn), 403, "AGE_INELIGIBLE");
  await error(await request(target, "POST", await player({ role: "coach" }), checkIn), 403, "FORBIDDEN");
  const actor = await player();
  await error(await request(target, "POST", { cookie: actor.cookie, origin }, checkIn), 403, "CSRF_INVALID");
  await error(await request(target, "POST", actor, { ...checkIn, proximityConsent: false }), 403, "CONSENT_REQUIRED");
  await error(await request(target, "POST", actor, { ...checkIn, proximity: { lat: 41.881, lng: -87.63 } }), 400, "VALIDATION_ERROR");
  await error(await request(target, "POST", actor, { ...checkIn, proximity: { lat: 42, lng: -87.63 } }), 403, "COURT_PROXIMITY_REQUIRED");
  await error(await request(target, "POST", actor, { ...checkIn, openCourts: 5 }), 400, "VALIDATION_ERROR");
  expect(store.createCheckIn).not.toHaveBeenCalled();
});

it("rejects wait estimates over 240 minutes and accepts the upper bound", async () => {
  const actor = await player();
  const target = `${path}/check-ins`;
  await error(await request(target, "POST", actor, { ...checkIn, waitMinutes: 241 }), 400, "VALIDATION_ERROR");
  expect(store.createCheckIn).not.toHaveBeenCalled();
  const response = await request(target, "POST", actor, { ...checkIn, waitMinutes: 240 });
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ checkIn: { waitMinutes: 240 } });
});

it("passes only the private observation, replays retries, and throttles another check-in", async () => {
  const actor = await player();
  const target = `${path}/check-ins`;
  const key = randomUUID();
  const report = { ...checkIn, note: "Private note" };
  const response = await request(target, "POST", actor, report, key);
  expect(response.status).toBe(201);
  const saved = await response.json();
  expect(saved).toEqual({
    checkIn: { ...observation, note: report.note, id: expect.any(String), courtId: court.id, createdAt: expect.any(String) },
    liveStatus: { ...observation, checkInCountLast60m: 1, lastCheckInAt: expect.any(String), isStale: false },
  });
  expect(store.createCheckIn).toHaveBeenCalledWith(court.id, actor.id, { ...observation, note: report.note }, expect.any(Number));
  const replay = await request(target, "POST", actor, report, key);
  expect(replay.status).toBe(201);
  expect(await replay.json()).toEqual(saved);
  await error(await request(target, "POST", actor, { ...checkIn, waitMinutes: 2 }, key), 409, "IDEMPOTENCY_CONFLICT");
  const limited = await request(target, "POST", actor, checkIn);
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  await error(limited, 429, "RATE_LIMITED");
  expect(store.createCheckIn).toHaveBeenCalledTimes(1);
});

it("validates run creation, auto-waitlists at capacity, promotes on leave, and rejects closed joins", async () => {
  const host = await player();
  const first = await player();
  const second = await player();
  joined.clear();
  await error(await request(`${path}/runs`, "POST", host, { ...timeInput(), format: "singles", maxPlayers: 3 }), 400, "VALIDATION_ERROR");
  const creation = await request(`${path}/runs`, "POST", host, { ...timeInput(), format: "singles", maxPlayers: 2 });
  expect(creation.status).toBe(201);
  expect(await creation.json()).toMatchObject({ joinedCount: 1, myStatus: "joined" });
  const replies = await Promise.all([first, second].map((actor) => request(joinPath, "POST", actor)));
  expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
  const memberships = await Promise.all(replies.map((reply) => reply.json())) as PublicCourtRun[];
  expect(memberships).toContainEqual(expect.objectContaining({ status: "full", joinedCount: 2, myStatus: "waitlisted", waitlistPosition: 1 }));
  const waiter = memberships[0].myStatus === "waitlisted" ? first : second;
  expect((await request(joinPath, "DELETE", host)).status).toBe(204);
  expect(await (await request(`${path}/runs`, "GET", waiter)).json())
    .toMatchObject({ items: [{ joinedCount: 2, waitlistCount: 0, myStatus: "joined" }], nextCursor: null });
  closed = true;
  await error(await request(joinPath, "POST", await player()), 409, "PUBLIC_COURT_RUN_CLOSED");
});

it("rejects runs longer than six hours and accepts exactly six hours", async () => {
  const actor = await player();
  const startsAt = timeInput().startsAt;
  const endsAt = (milliseconds: number) => new Date(Date.parse(startsAt) + milliseconds).toISOString();
  const input = { startsAt, format: "singles", maxPlayers: 2 };
  const max = 6 * 60 * 60 * 1000;
  await error(await request(`${path}/runs`, "POST", actor, { ...input, endsAt: endsAt(max + 1) }), 400, "VALIDATION_ERROR");
  expect(store.createRun).not.toHaveBeenCalled();
  expect((await request(`${path}/runs`, "POST", actor, { ...input, endsAt: endsAt(max) })).status).toBe(201);
});

it("replays a run creation after the scheduled start but rejects a new request", async () => {
  const actor = await player();
  const target = `${path}/runs`;
  const key = randomUUID();
  const input = { ...timeInput(), startsAt: new Date(Date.now() + 30_000).toISOString(), format: "singles", maxPlayers: 2 };
  const created = await request(target, "POST", actor, input, key);
  expect(created.status).toBe(201);
  const saved = await created.json();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(input.startsAt) + 1);
  try {
    const replay = await request(target, "POST", actor, input, key);
    expect(replay.status).toBe(201);
    expect(await replay.json()).toEqual(saved);
    await error(await request(target, "POST", actor, input), 400, "VALIDATION_ERROR");
    expect(store.createRun).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

it("rate-limits join submissions per player but does not charge idempotent retries", async () => {
  const actor = await player();
  const key = randomUUID();
  expect((await request(joinPath, "POST", actor, undefined, key)).status).toBe(200);
  expect((await request(joinPath, "POST", actor, undefined, key)).status).toBe(200);
  for (let i = 1; i < 20; i++) expect((await request(joinPath, "POST", actor)).status).toBe(200);
  const limited = await request(joinPath, "POST", actor);
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  await error(limited, 429, "RATE_LIMITED");
  expect(store.joinRun).toHaveBeenCalledTimes(20);
});

it("delegates eligible, court-scoped matchmaking to Competition without fabricating matches", async () => {
  const actor = await player();
  const target = `${path}/matchmaking`;
  await error(await request(target), 401, "UNAUTHENTICATED");
  await error(await request(`${target}?runId=${randomUUID()}`, "GET", actor), 404, "PUBLIC_COURT_RUN_NOT_FOUND");
  expect(findPartners).not.toHaveBeenCalled();
  const response = await request(`${target}?runId=${runId}&limit=5`, "GET", actor);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ items: [], nextCursor: null });
  expect(findPartners).toHaveBeenCalledWith({ courtId: court.id, actorId: actor.id, runId, limit: 5 });
});

it("protects preference reads and validates and CSRF-protects replacements", async () => {
  const target = "/public-courts/me/matchmaking-preferences";
  const actor = await player();
  const input = { optedIn: true, interestedCourtIds: [court.id], sharePlaystyle: true, shareRating: "both" };
  await error(await request(target), 401, "UNAUTHENTICATED");
  await error(await request(target, "GET", await player({ isMinor: true })), 403, "AGE_INELIGIBLE");
  expect(await (await request(target, "GET", actor)).json()).toMatchObject({ optedIn: false, shareRating: "none" });
  await error(await request(target, "PUT", { cookie: actor.cookie, origin }, input), 403, "CSRF_INVALID");
  await error(await request(target, "PUT", actor, { ...input, interestedCourtIds: [court.id, court.id.toUpperCase()] }),
    400, "VALIDATION_ERROR");
  expect(await (await request(target, "PUT", actor, input)).json()).toEqual(input);
  expect(store.setMatchmakingPreferences).toHaveBeenCalledExactlyOnceWith(actor.id, input);
});

it.each([
  ["GET", "/public-courts/cities", 60, 200, false],
  ["GET", "/public-courts", 60, 200, false],
  ["GET", path, 60, 200, false],
  ["GET", `${path}/runs`, 60, 200, true],
  ["GET", `${path}/matchmaking`, 60, 200, true],
  ["GET", "/public-courts/me/matchmaking-preferences", 60, 200, true],
  ["PUT", "/public-courts/me/matchmaking-preferences", 20, 200, true],
  ["POST", `${path}/runs`, 5, 201, true],
  ["DELETE", joinPath, 20, 204, true],
] as const)("rate-limits %s %s after %i requests", async (method, target, max, status, authenticated) => {
  const actor = authenticated ? await player() : {};
  const input = method === "PUT" ? { optedIn: false, interestedCourtIds: [], sharePlaystyle: false, shareRating: "none" }
    : method === "POST" ? { ...timeInput(), format: "singles", maxPlayers: 2 } : undefined;
  const key = randomUUID();
  for (let i = 0; i < max; i++) {
    expect((await request(target, method, actor, input, i === 0 ? key : undefined)).status).toBe(status);
  }
  if (method === "POST") expect((await request(target, method, actor, input, key)).status).toBe(status);
  const limited = await request(target, method, actor, input);
  await error(limited, 429, "RATE_LIMITED");
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  if (authenticated) expect((await request(target, method, await player(), input)).status).toBe(status);
});
