import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiServer } from "../../src/app.js";
import { sessionCookieName, sessionCsrfToken } from "../../src/auth/session.js";
import type { Match } from "../../src/compete/domain.js";
import { MemoryCompeteStore } from "../../src/compete/memory-store.js";
import { MemoryAuthStore } from "../../src/db/memory-store.js";

const origin = "https://courtside.test";
const startsAt = "2099-01-01T12:00:00Z";
const endsAt = "2099-01-01T13:00:00Z";
const score = { sets: [{ playerAGames: 6, playerBGames: 2 }, { playerAGames: 7, playerBGames: 6 }] };
const otherScore = { sets: [{ playerAGames: 2, playerBGames: 6 }, { playerAGames: 6, playerBGames: 7 }] };

describe("Phase 3 HTTP API", () => {
  let server: Server;
  let base: string;
  const league = randomUUID();
  const division = randomUUID();
  const matchId = randomUUID();
  const dispute = randomUUID();
  const forfeit = randomUUID();
  let a: string;
  let b: string;
  let c: string;
  let minor: string;
  let unscreened: string;
  const leaguePath = `/leagues/${league}`;
  const matchPath = `/matches/${matchId}`;
  const sessions = new Map<string, string>();

  beforeEach(async () => {
    const store = new MemoryAuthStore();
    const add = async (name: string, isMinor = false) => {
      const player = await store.register({ email: `${name}@example.test`, name, passwordHash: "fixture", role: "player", isMinor });
      const token = randomBytes(32).toString("base64url");
      await store.createSession({ userId: player.id, sessionToken: token, expires: new Date(Date.now() + 60_000) });
      sessions.set(player.id, token);
      return player.id;
    };
    [a, b, c, minor, unscreened] = await Promise.all([add("A"), add("B"), add("C"), add("Minor", true), add("Unknown")]);
    const fixtureMatch = (id: string): Match => ({
      id, source: "league", status: "unscheduled", divisionId: division, playerAId: a, playerBId: b, winnerId: null,
      scheduledStartsAt: null, scheduledEndsAt: null, courtBookingId: null, confirmedAt: null,
      windowStartsAt: null, windowEndsAt: null,
    });
    const compete = new MemoryCompeteStore({
      players: [a, b, c, minor, unscreened].map((id, index) => ({
        id, displayName: ["A", "B", "C", "Minor", "Unknown"][index], adult: index < 3, city: "Austin", state: "TX",
      })),
      leagues: [{
        id: league, name: "Spring", city: "Austin", state: "TX", startsAt: new Date(startsAt), endsAt: new Date(endsAt),
        currency: "usd", feeCents: 0,
        divisions: [{ id: division, name: "Singles", levelMin: 3, levelMax: 5, capacity: 2, junior: false, enrolling: true, format: "singles" }],
      }],
      matches: [fixtureMatch(matchId), fixtureMatch(dispute), {
        ...fixtureMatch(forfeit), status: "forfeited", winnerId: a, confirmedAt: new Date("2000-01-01"),
      }],
    });
    server = createApiServer({ store, compete, origin, authSecret: randomUUID() });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local address");
    base = `http://127.0.0.1:${address.port}/api/v1`;
  });

  afterEach(async () => {
    sessions.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const request = (path: string, user?: string, method = "GET", input?: unknown, key: string = randomUUID(), headers?: Record<string, string>) =>
    fetch(base + path, {
      method, body: input === undefined ? undefined : JSON.stringify(input),
      headers: {
        ...(user && { authorization: `Bearer ${sessions.get(user)}` }),
        ...(method !== "GET" && { "Idempotency-Key": key }),
        ...(input !== undefined && { "content-type": "application/json" }),
        ...headers,
      },
    });
  const expectError = async (response: Response, status: number, code: string) => {
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: { code } });
  };

  it("filters league discovery, assigns the division and protects enrollment and standings", async () => {
    await expectError(await request("/play"), 401, "UNAUTHENTICATED");
    expect(await (await request("/play", minor)).json()).toMatchObject({ gauntletRuns: "/api/v1/gauntlet/runs" });
    expect(await (await request("/leagues?city=Nowhere", a)).json()).toEqual({ items: [], nextCursor: null });
    expect(await (await request("/leagues?city=austin&state=TX", a)).json()).toMatchObject({ items: [{ id: league }] });
    expect(await (await request(`${leaguePath}/divisions`, a)).json()).toEqual({ items: [{ id: division, name: "Singles" }], nextCursor: null });
    await expectError(await request(`${leaguePath}/divisions/${division}/standings`, a), 403, "FORBIDDEN");
    const path = `${leaguePath}/enrollments`;
    await expectError(await request(path, minor, "POST"), 403, "MINOR_COMPETITION_RESTRICTED");
    await expectError(await request(path, unscreened, "POST"), 403, "AGE_INELIGIBLE");
    const key = randomUUID();
    const created = await request(path, a, "POST", undefined, key);
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const location = created.headers.get("location")!.slice("/api/v1".length);
    const enrollment = await created.json();
    expect(enrollment).toMatchObject({ leagueId: league, divisionId: division, status: "confirmed", paymentState: "not_required" });
    expect(await (await request(path, a, "POST", undefined, key)).json()).toEqual(enrollment);
    expect(await (await request(location, a)).json()).toEqual(enrollment);
    await expectError(await request(location, b), 404, "LEAGUE_ENROLLMENT_NOT_FOUND");
    await expectError(await request(path, a, "POST"), 409, "LEAGUE_ENROLLMENT_CONFLICT");
    expect((await request(path, b, "POST")).status).toBe(201);
    await expectError(await request(path, c, "POST"), 409, "LEAGUE_ENROLLMENT_UNAVAILABLE");
    expect(await (await request(`${leaguePath}/divisions/${division}/standings`, a)).json()).toEqual({ items: [], nextCursor: null });
  });

  it("requires same-origin session CSRF and rejects stale or foreign schedule acceptance", async () => {
    const token = sessions.get(a)!;
    const cookie = `${sessionCookieName}=${token}`;
    const path = `${matchPath}/schedule`;
    await expectError(await request(path, undefined, "POST", { startsAt, endsAt }, undefined, { cookie }), 403, "CSRF_INVALID");
    const created = await request(path, undefined, "POST", { startsAt, endsAt }, undefined, {
      cookie, origin, "x-csrf-token": sessionCsrfToken(token),
    });
    expect(created.status).toBe(200);
    const first = (await created.json()).scheduleProposal.id;
    const key = randomUUID();
    const second = (await (await request(path, a, "POST", { startsAt, endsAt }, key)).json()).scheduleProposal.id;
    expect(first).not.toBe(second);
    await expectError(await request(path, a, "POST", { startsAt, endsAt: "2099-01-01T14:00:00Z" }, key), 409, "IDEMPOTENCY_CONFLICT");
    await expectError(await request(`${path}/accept`, b, "POST", { proposalId: first }), 409, "MATCH_STATE_CONFLICT");
    await expectError(await request(`${path}/accept`, a, "POST", { proposalId: second }), 409, "MATCH_STATE_CONFLICT");
    await expectError(await request(`${path}/accept`, c, "POST", { proposalId: second }), 404, "MATCH_NOT_FOUND");
    expect(await (await request(`${path}/accept`, b, "POST", { proposalId: second })).json()).toMatchObject({
      status: "scheduled", scheduleProposal: null, scheduledStartsAt: "2099-01-01T12:00:00.000Z",
    });
    await expectError(await request(`${path}/accept`, b, "POST", { proposalId: first }), 409, "MATCH_STATE_CONFLICT");
    expect(await (await request(matchPath, a)).json()).toMatchObject({ status: "scheduled" });
  });

  it("confirms simultaneous identical reports once, excludes disputes and forfeits, and updates standings", async () => {
    for (const actor of [a, b]) expect((await request(`${leaguePath}/enrollments`, actor, "POST")).status).toBe(201);
    const report = `${matchPath}/score-reports`;
    await expectError(await request(report, a, "POST", { sets: [{ playerAGames: 6, playerBGames: 6 }] }), 400, "VALIDATION_ERROR");
    const outcomes = await Promise.all([request(report, a, "POST", score), request(report, b, "POST", score)]);
    expect(await Promise.all(outcomes.map(async (response) => (await response.json()).status))).toEqual(
      expect.arrayContaining(["awaiting_confirmation", "confirmed"]),
    );
    await expectError(await request(report, b, "POST", score), 409, "MATCH_STATE_CONFLICT");
    const differing = `/matches/${dispute}/score-reports`;
    await request(differing, a, "POST", score);
    expect(await (await request(differing, b, "POST", otherScore)).json()).toMatchObject({ status: "disputed", result: null });
    expect(await (await request("/profiles/player/me/rating-history", a)).json()).toEqual({
      courtsideRating: 1516, ratingConfidence: "provisional", nextCursor: null,
      items: [{ matchId, algorithmVersion: expect.any(String), appliedAt: expect.any(String),
        ratingBefore: 1500, ratingAfter: 1516, ratedMatches: 1, confidence: "provisional" }],
    });
    expect(await (await request(`${leaguePath}/divisions/${division}/standings`, a)).json()).toMatchObject({
      items: [{ rank: 1, displayName: "A", wins: 1, losses: 0 }, { rank: 2, displayName: "B", wins: 0, losses: 1 }],
    });
  });

  it("scopes cursors and hides blocked matches and assignments before pagination", async () => {
    const first = await (await request("/matches?limit=1", a)).json();
    expect(first.items).toHaveLength(1);
    const next = `/matches?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`;
    expect((await request(next, a)).status).toBe(200);
    await expectError(await request(next, b), 400, "VALIDATION_ERROR");
    const target = { kind: "match", id: matchId };
    const block = await (await request("/safety/blocks", a, "POST", target)).json();
    expect(await (await request("/safety/blocks", a, "POST", target)).json()).toEqual(block);
    expect(await (await request("/safety/blocks", a)).json()).toMatchObject({ items: [block] });
    expect(await (await request("/matches?limit=1", b)).json()).toEqual({ items: [], nextCursor: null });
    await expectError(await request(matchPath, a), 404, "MATCH_NOT_FOUND");
    expect((await request("/safety/reports", b, "POST", { target, reason: "unsafe_conduct" })).status).toBe(201);
    await expectError(await request("/safety/reports", c, "POST", { target, reason: "unsafe_conduct" }), 404, "SAFETY_TARGET_NOT_FOUND");
    await expectError(await request(`/safety/blocks/${block.id}`, b, "DELETE"), 404, "BLOCK_NOT_FOUND");
    expect((await request(`/safety/blocks/${block.id}`, a, "DELETE")).status).toBe(204);
    expect(await (await request(matchPath, a)).json()).toMatchObject({ status: "disputed", result: null });
  });

  it("matches eligible nearby unblocked Gauntlet runs and allows only waiting cancellation", async () => {
    const path = "/gauntlet/runs";
    const waiting = await request(path, a, "POST");
    const { id } = await waiting.json();
    expect(waiting.status).toBe(201);
    expect(await (await request(`${path}/${id}`, a)).json()).toMatchObject({ status: "matching" });
    await expectError(await request(`${path}/${id}`, b), 404, "GAUNTLET_RUN_NOT_FOUND");
    await expectError(await request(path, a, "POST"), 409, "GAUNTLET_RUN_ACTIVE");
    await request("/safety/blocks", a, "POST", { kind: "profile", id: b });
    const second = await (await request(path, b, "POST")).json();
    expect(second).toMatchObject({ status: "matching", currentMatchId: null });
    expect(await (await request(`${path}/${id}/cancel`, a, "POST")).json()).toMatchObject({ status: "cancelled" });
    expect(await (await request(path, c, "POST")).json()).toMatchObject({ status: "in_progress", currentMatchId: expect.any(String) });
    const page = await (await request(path, a)).json();
    expect(page.items).toMatchObject([{ status: "cancelled" }]);
    await expectError(await request(`${path}/${second.id}/cancel`, b, "POST"), 409, "GAUNTLET_RUN_STATE_CONFLICT");
    const block = await (await request("/safety/blocks", b, "POST", { kind: "gauntlet_run", id: second.id })).json();
    expect(block.id).toEqual(expect.any(String));
    await expectError(await request(`${path}/${second.id}`, b), 404, "GAUNTLET_RUN_NOT_FOUND");
    expect(await (await request(path, b)).json()).toEqual({ items: [], nextCursor: null });
    expect(await (await request(path, b, "POST")).json()).toMatchObject({ status: "matching", currentMatchId: null });
    expect(await (await request(path, c, "POST")).json()).toMatchObject({ status: "matching", currentMatchId: null });
  });

  it("allows reports against visible profiles but not in either direction after a block", async () => {
    const report = (actor: string, target: string) =>
      request("/safety/reports", actor, "POST", { target: { kind: "profile", id: target }, reason: "other" });
    expect((await report(a, b)).status).toBe(201);
    expect((await request("/safety/blocks", a, "POST", { kind: "profile", id: b })).status).toBe(200);
    await expectError(await report(a, b), 404, "SAFETY_TARGET_NOT_FOUND");
    await expectError(await report(b, a), 404, "SAFETY_TARGET_NOT_FOUND");
    await expectError(await report(a, c), 404, "SAFETY_TARGET_NOT_FOUND");
  });

  it("replays an assigned Gauntlet start without the blocked match ID", async () => {
    const path = "/gauntlet/runs";
    await request(path, a, "POST");
    const key = randomUUID();
    const started = await request(path, b, "POST", undefined, key);
    const run = await started.json();
    expect(run.currentMatchId).toEqual(expect.any(String));
    await request("/safety/blocks", a, "POST", { kind: "profile", id: b });
    const replay = await request(path, b, "POST", undefined, key);
    expect(replay.status).toBe(201);
    expect(await replay.json()).toMatchObject({ id: run.id, currentMatchId: null });
  });

  it("ends both Gauntlet runs after a score dispute without rating the match", async () => {
    const path = "/gauntlet/runs";
    const first = await (await request(path, a, "POST")).json();
    const second = await (await request(path, b, "POST")).json();
    const report = `/matches/${second.currentMatchId}/score-reports`;
    await request(report, a, "POST", score);
    expect(await (await request(report, b, "POST", otherScore)).json()).toMatchObject({ status: "disputed" });
    for (const [actor, run] of [[a, first], [b, second]] as const) {
      expect(await (await request(`${path}/${run.id}`, actor)).json()).toMatchObject({ status: "cancelled", completedMatches: 0 });
      expect(await (await request("/profiles/player/me/rating-history", actor)).json()).toMatchObject({ items: [] });
      expect((await request(path, actor, "POST")).status).toBe(201);
    }
  });

  it("validates write metadata and rate-limits before side effects", async () => {
    const path = `/matches/${matchId}/schedule`;
    await expectError(await request(path, a, "POST", { startsAt, endsAt, proposedByUserId: b }), 400, "VALIDATION_ERROR");
    await expectError(await request(path, a, "POST", { startsAt, endsAt }, ""), 400, "VALIDATION_ERROR");
    for (let attempt = 0; attempt < 58; attempt++) {
      expect((await request(path, a, "POST", { startsAt, endsAt })).status).toBe(200);
    }
    const rejected = await request(path, a, "POST", { startsAt, endsAt });
    expect(Number(rejected.headers.get("retry-after"))).toBeGreaterThan(0);
    await expectError(rejected, 429, "RATE_LIMITED");
  });
});
