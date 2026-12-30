import { describe, expect, it } from "vitest";
import { compareRank, scoreActivity, type RankKey, type ScoringEvent } from "../../src/scoring.js";

const date = (value: string) => new Date(value);
const window = { start: date("2026-01-01Z"), end: date("2026-02-01Z") };
const joined = date("2026-01-02Z"), now = date("2026-02-02Z");
const session = (id: string, completed: string, seconds: number, qualified: string, verified = false, link?: string): ScoringEvent =>
  ({ id, kind: "session", playerId: "a", at: date(completed), startsAt: new Date(+date(completed) - seconds * 1000),
    qualifiedAt: date(qualified), verified, link });

describe("challenge scoring", () => {
  it("uses completion in the half-open window and current enrollment, and rejects future qualification", () => {
    const events = [
      session("a", "2026-01-01T23:59:59Z", 900, "2026-01-03Z"),
      session("b", "2026-01-02Z", 900, "2026-01-03Z"),
      session("c", "2026-01-31T23:59:59.999Z", 900, "2026-02-01Z", true),
      session("d", "2026-02-01Z", 900, "2026-02-01Z"),
      session("e", "2026-01-04Z", 900, "2026-02-03Z"),
    ];
    expect(scoreActivity(events, "sessions_count", window, joined, now)).toEqual({
      score: 2, achievedAt: "2026-02-01T00:00:00.000Z", verifiedActivityCount: 1,
    });
    expect(scoreActivity([], "verified_wins", window, joined, now))
      .toEqual({ score: 0, achievedAt: null, verifiedActivityCount: 0 });
  });

  it("counts distinct qualifying sessions, floors summed minutes and rounds club hours half up", () => {
    const events = [
      session("a", "2026-01-02T20:00Z", 900, "2026-01-05Z", true, "booking:a"),
      session("duplicate", "2026-01-02T20:00Z", 900, "2026-01-04Z", false, "booking:a"),
      session("b", "2026-01-03T20:00Z", 899, "2026-01-06Z"),
      session("c", "2026-01-04T20:00Z", 1, "2026-01-07Z"),
    ];
    expect(scoreActivity(events, "sessions_count", window, joined, now)).toEqual({
      score: 1, achievedAt: "2026-01-05T00:00:00.000Z", verifiedActivityCount: 1,
    });
    expect(scoreActivity(events, "court_time_minutes", window, joined, now).score).toBe(30);
    const long = session("long", "2026-01-04T20:00Z", 7686, "2026-01-05Z");
    expect(scoreActivity([long], "club_hours", window, joined, now).score).toBe(2.14);
  });

  it("replays completed UTC dates by server qualification and counts verified activity outside the longest streak", () => {
    const events = [
      session("a", "2026-01-05T01:00Z", 900, "2026-01-05T02:00Z", true),
      session("b", "2026-01-07T01:00Z", 900, "2026-01-07T02:00Z"),
      session("c", "2026-01-06T01:00Z", 900, "2026-01-08T02:00Z", true),
      session("d", "2026-01-12T01:00Z", 900, "2026-01-12T02:00Z", true),
      session("e", "2026-01-06T03:00Z", 900, "2026-01-13T02:00Z"),
    ];
    expect(scoreActivity(events, "streak_days", window, joined, now)).toEqual({
      score: 3, achievedAt: "2026-01-08T02:00:00.000Z", verifiedActivityCount: 3,
    });
  });

  it("counts verified wins once, and compares score, qualification time, verified count and canonical ID in order", () => {
    const match = { id: "match", playerId: "a", kind: "match", at: date("2026-01-03Z"), qualifiedAt: date("2026-01-04Z") } as const;
    expect(scoreActivity([match, match], "verified_wins", window, joined, now)).toEqual({
      score: 1, achievedAt: "2026-01-04T00:00:00.000Z", verifiedActivityCount: 1,
    });
    const keys: RankKey[] = [[3, 9, 0, "z"], [2, 1, 0, "z"], [2, 2, 2, "a"], [2, 2, 2, "b"], [2, 2, 1, "a"]];
    expect([...keys].reverse().sort(compareRank)).toEqual(keys);
  });
});
