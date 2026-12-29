export const activityWindows = ["week", "month", "all_time"] as const;
export const challengeMetrics = ["court_hours", "sessions", "skill_score", "points", "matches_won", "rally_streak"] as const;
export const legacyChallengeMetrics = ["court_hours", "sessions", "skill_score"] as const;
export const leaderboardMetrics = ["elo", "activity_score", "court_hours", "sessions", "confirmed_wins"] as const;
export type ChallengeMetric = typeof challengeMetrics[number];
export type ActivityMetric = Exclude<typeof leaderboardMetrics[number], "elo">;
export type ScoreWindow = { start: Date; end: Date };
export type ScoringEvent =
  | { playerId: string; kind: "session"; startsAt: Date; at: Date; points?: number }
  | { playerId: string; kind: "match"; won: boolean; at: Date; points?: number }
  | { playerId: string; kind: "points"; at: Date; points: number };

export const SCORING_ALGORITHM_DOC = {
  version: "v1",
  weights: { courtHours: 10, sessionsCount: 5, confirmedMatches: 15, confirmedWins: 25 },
  windows: {
    week: "Monday 00:00 UTC through now",
    month: "First day of the current month 00:00 UTC through now",
    all_time: "Unix epoch through now",
    challenge: "Starts at startsAt and ends at the earlier of now and endsAt",
    boundaries: "Inclusive. A session must be entirely inside the window; matches count at confirmation.",
  },
  tieBreakers: ["score DESC", "confirmedWins DESC", "courtHours DESC", "sessionsCount DESC", "completedAt ASC NULLS LAST", "playerId ASC"],
  privacyGates: ["Screened adult players only", "Leaderboard visibility opt-in", "No block in either direction"],
  challengeMetrics: { court_hours: "courtHours", sessions: "sessionsCount", skill_score: "activityScore",
    points: "points", matches_won: "confirmedWins", rally_streak: "No verified rally data available yet" },
  activityScore: "round2(courtHours * 10 + sessionsCount * 5 + confirmedMatches * 15 + confirmedWins * 25)",
  pointLedger: {
    session_logged: 5, match_played: 15, match_win: 25,
    challenge_completed: "Existing ledger awards only",
    gauntlet_win: "Existing ledger awards only; a Gauntlet match also counts as an ordinary confirmed match",
    courtHours: "Calculated from exact session durations; not stored as integer ledger points",
    note: "The points challenge metric uses ledger point values when present and base weights for qualifying sessions/matches without entries. Ledger awards do not change activityScore.",
  },
};

export function activityWindow(window: typeof activityWindows[number], now: Date): ScoreWindow {
  const start = new Date(0);
  if (window === "month") start.setUTCFullYear(now.getUTCFullYear(), now.getUTCMonth(), 1);
  if (window === "week") {
    start.setUTCFullYear(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (now.getUTCDay() + 6) % 7);
  }
  return { start, end: now };
}

export function challengeWindow(challenge: { startsAt: string; endsAt: string }, now: Date): ScoreWindow {
  return { start: new Date(challenge.startsAt), end: new Date(Math.min(now.getTime(), Date.parse(challenge.endsAt))) };
}

const round2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;
function metrics(durationMs: number, sessionsCount: number, confirmedMatches: number, confirmedWins: number) {
  const courtHours = Math.round(durationMs / 36_000) / 100;
  const weights = SCORING_ALGORITHM_DOC.weights;
  const activityScore = round2(courtHours * weights.courtHours + sessionsCount * weights.sessionsCount
    + confirmedMatches * weights.confirmedMatches + confirmedWins * weights.confirmedWins);
  return { courtHours, sessionsCount, confirmedMatches, confirmedWins, activityScore };
}

export function metricValue(metric: ActivityMetric | ChallengeMetric, score: ReturnType<typeof metrics> & { points: number }) {
  switch (metric) {
    case "court_hours": return score.courtHours;
    case "sessions": return score.sessionsCount;
    case "confirmed_wins":
    case "matches_won": return score.confirmedWins;
    case "points": return score.points;
    case "rally_streak": return 0;
    case "activity_score":
    case "skill_score": return score.activityScore;
  }
}

export function scoreActivity(events: ScoringEvent[], window: ScoreWindow, goal?: { metric: ChallengeMetric; target: number }) {
  let durationMs = 0, sessionsCount = 0, confirmedMatches = 0, confirmedWins = 0, points = 0;
  const weights = SCORING_ALGORITHM_DOC.weights;
  let completedAt: string | null = null;
  for (const event of [...events].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (event.at < window.start || event.at > window.end) continue;
    if (event.kind === "session") {
      if (event.startsAt < window.start || event.startsAt >= event.at) continue;
      durationMs += event.at.getTime() - event.startsAt.getTime();
      sessionsCount++;
      points += event.points ?? weights.sessionsCount;
    } else if (event.kind === "match") {
      confirmedMatches++;
      if (event.won) confirmedWins++;
      points += event.points ?? (weights.confirmedMatches + (event.won ? weights.confirmedWins : 0));
    } else {
      points += event.points;
    }
    if (goal && completedAt === null
      && metricValue(goal.metric, { ...metrics(durationMs, sessionsCount, confirmedMatches, confirmedWins), points }) >= goal.target) {
      completedAt = event.at.toISOString();
    }
  }
  return { ...metrics(durationMs, sessionsCount, confirmedMatches, confirmedWins), points, completedAt };
}

export type RankKey = [number, number, number, number, string | null, string];
export function compareRank(a: RankKey, b: RankKey) {
  return b[0] - a[0] || b[1] - a[1] || b[2] - a[2] || b[3] - a[3]
    || (a[4] === b[4] ? 0 : a[4] === null ? 1 : b[4] === null ? -1 : Date.parse(a[4]) - Date.parse(b[4]))
    || a[5].localeCompare(b[5]);
}
