export const challengeTypes = ["court_time_minutes", "sessions_count", "verified_wins", "streak_days", "club_hours"] as const;
export type ChallengeType = typeof challengeTypes[number];

const eligibility = "Only distinct eligible activity completed during the UTC challenge window, in scope and while enrolled counts.";
export const scoringRules = {
  court_time_minutes: { unit: "minutes", rule: eligibility + " Floor the sum of qualifying on-court seconds divided by 60." },
  sessions_count: { unit: "sessions", rule: eligibility + " Count tennis sessions lasting at least 900 seconds." },
  verified_wins: { unit: "wins", rule: eligibility + " Count played, verified singles and doubles wins, once per match per winning player." },
  streak_days: { unit: "days", rule: eligibility + " Count the longest run of consecutive UTC dates with a qualifying tennis session." },
  club_hours: { unit: "hours", rule: eligibility + " Sum qualifying on-court seconds linked to the challenge club, divide by 3600, then round half up to two decimals." },
} as const;
export const tieBreakRule = ["score_desc", "achievedAt_asc", "verifiedActivityCount_desc", "playerId_asc"] as const;

export type ScoreWindow = { start: Date; end: Date };
type Input = { id: string; playerId: string; at: Date; qualifiedAt: Date };
export type ScoringEvent = Input & ({ kind: "session"; startsAt: Date; verified: boolean; link?: string | null }
  | { kind: "match" });

const dayMs = 86_400_000;

export function scoreActivity(events: ScoringEvent[], type: ChallengeType, window: ScoreWindow, joinedAt: Date, now: Date) {
  const start = Math.max(+window.start, +joinedAt);
  const inputs = new Map<string, ScoringEvent>();
  for (const event of events) {
    if (+event.at < start || event.at >= window.end || event.at > now || event.qualifiedAt > now) continue;
    if (event.kind === "match" ? type !== "verified_wins" : type === "verified_wins" || event.startsAt >= event.at
        || (type === "sessions_count" && +event.at - +event.startsAt < 900_000)) continue;
    const key = event.kind === "match" ? `match:${event.id}` : event.link ?? `session:${event.id}`;
    const previous = inputs.get(key);
    const verified = event.kind === "match" || event.verified;
    const previousVerified = previous && (previous.kind === "match" || previous.verified);
    if (!previous || (verified && !previousVerified) || (verified === previousVerified &&
        (+event.qualifiedAt < +previous.qualifiedAt || (+event.qualifiedAt === +previous.qualifiedAt && event.id < previous.id)))) {
      inputs.set(key, event);
    }
  }

  let score = 0, durationMs = 0, verifiedActivityCount = 0, achievedAt: string | null = null;
  const streakEdges = new Map<number, number>();
  for (const event of [...inputs.values()].sort((a, b) => +a.qualifiedAt - +b.qualifiedAt)) {
    let next = score;
    if (event.kind === "match" || event.verified) verifiedActivityCount++;
    if (event.kind === "match" || type === "sessions_count") {
      next++;
    } else if (type === "streak_days") {
      const day = Math.floor(+event.at / dayMs);
      if (!streakEdges.has(day)) {
        const left = streakEdges.get(day - 1) ?? 0, right = streakEdges.get(day + 1) ?? 0;
        const length = left + 1 + right;
        streakEdges.set(day, length).set(day - left, length).set(day + right, length);
        next = Math.max(score, length);
      }
    } else {
      durationMs += +event.at - +event.startsAt;
      next = type === "club_hours" ? Math.round(durationMs / 36_000) / 100 : Math.floor(durationMs / 60_000);
    }
    if (next > score) achievedAt = event.qualifiedAt.toISOString();
    score = next;
  }
  return { score, achievedAt, verifiedActivityCount };
}

export type RankKey = [number, number, number, string];
export function compareRank(a: RankKey, b: RankKey) {
  return b[0] - a[0] || a[1] - b[1] || b[2] - a[2] || (a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0);
}
