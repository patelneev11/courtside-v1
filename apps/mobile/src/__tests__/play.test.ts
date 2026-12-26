import { afterEach, expect, it, vi } from "vitest";
import { acceptSchedule, cancelRun, getEnrollment, getMatch, getPlay, getRun, joinLeague, listDivisions, listLeagues,
  listMatches, listRuns, listStandings, proposeSchedule, reportScore, startRun } from "../api/play";
import { getVisibility, listLeaderboard, listRatingHistory, setVisibility } from "../api/ratings";
import { createSafetyBlock, createSafetyReport, deleteSafetyBlock, listSafetyBlocks } from "../api/safety";

afterEach(() => vi.unstubAllGlobals());

it("uses the contract routes, methods, pagination, payloads and bearer idempotency headers", async () => {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({}));
  vi.stubGlobal("fetch", fetchMock);
  const target = { kind: "match", id: "m" } as const;
  const time = { startsAt: "2027-01-01T10:00:00Z", endsAt: "2027-01-01T11:00:00Z", bookingId: "b" };
  const sets = [{ playerAGames: 6, playerBGames: 3 }];
  const report = { target, reason: "other", details: "Details" } as const;
  const cases = [
    [getPlay("token"), "/play", "GET"],
    [listLeagues("token", { city: "New York", state: "NY", cursor: "a&b" }), "/leagues?city=New%20York&state=NY&cursor=a%26b", "GET"],
    [listDivisions("token", "l", { cursor: "next" }), "/leagues/l/divisions?cursor=next", "GET"],
    [listStandings("token", "l", "d", { limit: 12 }), "/leagues/l/divisions/d/standings?limit=12", "GET"],
    [joinLeague("token", "l", "key"), "/leagues/l/enrollments", "POST"],
    [getEnrollment("token", "l", "e"), "/leagues/l/enrollments/e", "GET"],
    [listMatches("token"), "/matches", "GET"],
    [getMatch("token", "m/1"), "/matches/m%2F1", "GET"],
    [proposeSchedule("token", "m", time, "key"), "/matches/m/schedule", "POST", time],
    [acceptSchedule("token", "m", "p", "key"), "/matches/m/schedule/accept", "POST", { proposalId: "p" }],
    [reportScore("token", "m", sets, "key"), "/matches/m/score-reports", "POST", { sets }],
    [listRuns("token"), "/gauntlet/runs", "GET"],
    [startRun("token", "key"), "/gauntlet/runs", "POST"],
    [getRun("token", "g"), "/gauntlet/runs/g", "GET"],
    [cancelRun("token", "g", "key"), "/gauntlet/runs/g/cancel", "POST"],
    [listRatingHistory("token", { limit: 5 }), "/profiles/player/me/rating-history?limit=5", "GET"],
    [listLeaderboard("token", { city: "Boston", state: "MA" }), "/leaderboards?city=Boston&state=MA", "GET"],
    [listLeaderboard("token", { clubId: "c" }), "/leaderboards?clubId=c", "GET"],
    [listLeaderboard("token", { clubId: "c", courtName: "Court 1" }), "/leaderboards?clubId=c&courtName=Court%201", "GET"],
    [getVisibility("token"), "/leaderboards/me/visibility", "GET"],
    [setVisibility("token", false, "key"), "/leaderboards/me/visibility", "PUT", { visible: false }],
    [listSafetyBlocks("token"), "/safety/blocks", "GET"],
    [createSafetyBlock("token", target, "key"), "/safety/blocks", "POST", target],
    [deleteSafetyBlock("token", "b", "key"), "/safety/blocks/b", "DELETE"],
    [createSafetyReport("token", report, "key"), "/safety/reports", "POST", report],
  ] as const;
  await Promise.all(cases.map(([promise]) => promise));
  for (const [index, [, route, method, body]] of cases.entries()) {
    const [url, request] = fetchMock.mock.calls[index];
    expect(new URL(String(url)).pathname + new URL(String(url)).search).toBe(`/api/v1${route}`);
    expect(request?.method).toBe(method);
    expect(request?.body).toBe(body ? JSON.stringify(body) : undefined);
    expect(new Headers(request?.headers).get("Authorization")).toBe("Bearer token");
    expect(new Headers(request?.headers).get("Idempotency-Key")).toBe(method === "GET" ? null : "key");
  }
});
