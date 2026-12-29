import { describe, expect, it } from "vitest";
import { activityWindow, challengeWindow, compareRank, metricValue, scoreActivity, type RankKey, type ScoringEvent } from "../../src/scoring.js";

const now = new Date("2026-01-01T16:00:00Z");

describe("activity scoring", () => {
  it("uses UTC calendar windows and caps the challenge window at now or the end", () => {
    expect(activityWindow("week", now)).toEqual({ start: new Date("2025-12-29Z"), end: now });
    expect(activityWindow("week", new Date("2026-01-04T23:59:59Z")).start).toEqual(new Date("2025-12-29Z"));
    expect(activityWindow("month", now)).toEqual({ start: new Date("2026-01-01Z"), end: now });
    expect(activityWindow("all_time", now)).toEqual({ start: new Date(0), end: now });
    const challenge = { startsAt: "2025-12-30T00:00:00Z", endsAt: "2026-01-02T00:00:00Z" };
    const window = challengeWindow(challenge, now);
    expect(window).toEqual({ start: new Date(challenge.startsAt), end: now });
    expect(challengeWindow(challenge, new Date("2026-01-03Z")).end).toEqual(new Date(challenge.endsAt));
    expect(scoreActivity([], challengeWindow(challenge, new Date("2025-12-28Z"))).completedAt).toBeNull();
  });

  it("credits completed sessions and confirmed matches on inclusive boundaries and rounds total hours", () => {
    const window = activityWindow("month", now);
    const session = (startsAt: Date, at: Date): ScoringEvent => ({ playerId: "a", kind: "session", startsAt, at });
    const match = (at: Date, won: boolean): ScoringEvent => ({ playerId: "a", kind: "match", at, won });
    const events = [
      match(now, true), session(window.start, new Date("2026-01-01T01:20Z")), match(window.start, false),
      session(new Date("2025-12-31T23:59Z"), now), match(new Date(+now + 1), true),
      session(window.start, new Date(+now + 1)),
    ];
    const scored = scoreActivity(events, window, { metric: "skill_score", target: 30 });
    expect(scored).toEqual({
      courtHours: 1.33, sessionsCount: 1, confirmedMatches: 2, confirmedWins: 1,
      activityScore: 73.3, points: 60, completedAt: "2026-01-01T01:20:00.000Z",
    });
    expect(metricValue("court_hours", scored)).toBe(1.33);
    expect(metricValue("sessions", scored)).toBe(1);
    expect(metricValue("skill_score", scored)).toBe(73.3);
    expect(metricValue("matches_won", scored)).toBe(1);
    expect(metricValue("rally_streak", scored)).toBe(0);
    const bonus = { kind: "points", playerId: "a", at: now, points: 10 } as const;
    expect(scoreActivity([...events, bonus], window, { metric: "points", target: 65 }))
      .toMatchObject({ points: 70, activityScore: 73.3, completedAt: now.toISOString() });
    expect(scoreActivity(events, window, { metric: "sessions", target: 2 }).completedAt).toBeNull();
    expect(scoreActivity([], window)).toEqual({
      courtHours: 0, sessionsCount: 0, confirmedMatches: 0, confirmedWins: 0, activityScore: 0, points: 0, completedAt: null,
    });
  });

  it("rounds an exact half-hundredth of a court hour up and completes the target", () => {
    const window = activityWindow("month", now);
    const startsAt = window.start;
    const at = new Date("2026-01-01T02:08:06Z");
    const event = { kind: "session", playerId: "a", startsAt, at } as const;
    const goal = { metric: "court_hours", target: 2.14 } as const;
    expect(scoreActivity([{ ...event, at: new Date(+at - 1) }], window, goal))
      .toMatchObject({ courtHours: 2.13, completedAt: null });
    expect(scoreActivity([event], window, goal))
      .toMatchObject({ courtHours: 2.14, completedAt: at.toISOString() });
  });

  it("uses each tie-breaker in order and places null completion last", () => {
    const early = "2026-01-01T00:00:00.000Z", late = "2026-01-01T00:00:01.000Z";
    const keys: RankKey[] = [
      [6, 0, 0, 0, null, "z"],
      [5, 2, 0, 0, null, "z"],
      [5, 1, 2, 0, null, "z"],
      [5, 1, 1, 2, null, "z"],
      [5, 1, 1, 1, early, "a"],
      [5, 1, 1, 1, early, "b"],
      [5, 1, 1, 1, late, "a"],
      [5, 1, 1, 1, null, "a"],
    ];
    expect([...keys].reverse().sort(compareRank)).toEqual(keys);
  });
});
