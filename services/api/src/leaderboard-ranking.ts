import type { ActivityStore, Scope } from "./db/activity-store.js";
import type { AccountRecord } from "./db/types.js";
import { screenedAdult, type Paginate } from "./phase-http.js";
import { compareRank, metricValue, scoreActivity, type ActivityMetric, type ChallengeMetric, type RankKey,
  type ScoreWindow, type ScoringEvent } from "./scoring.js";

type Goal = { metric: ChallengeMetric; target: number };
export const displayName = (account: AccountRecord | null) => account?.name?.trim().slice(0, 120) || "Player";

export function challengeScope(challenge: { clubId: string | null; city: string | null; state: string | null }): Scope | undefined {
  if (challenge.clubId) return { clubId: challenge.clubId };
  if (challenge.city && challenge.state) return { city: challenge.city, state: challenge.state };
}

export function scoringLeaderboard(store: ActivityStore, getAccount: (id: string) => Promise<AccountRecord | null>, page: Paginate) {
  return async (actor: AccountRecord, window: ScoreWindow, metric: ActivityMetric | ChallengeMetric, scope: Scope | undefined,
    binding: unknown[], pagination: { cursor?: string; limit: number }, challenge?: Goal & { playerIds: string[] }) => {
    const venues = scope ? await store.scoringVenues(scope, actor.id) : undefined;
    const events = metric === "rally_streak" ? [] : await store.scoringEvents(window, venues, challenge?.playerIds, metric === "points");
    const byPlayer = new Map<string, ScoringEvent[]>();
    for (const event of events) {
      const existing = byPlayer.get(event.playerId);
      if (existing) existing.push(event);
      else byPlayer.set(event.playerId, [event]);
    }
    const eligible = await Promise.all([...byPlayer].map(async ([id, playerEvents]) => {
      if (await store.blocked(actor.id, id) || !await store.visible(id)) return null;
      const account = id === actor.id ? actor : await getAccount(id);
      if (!account || !screenedAdult(account)) return null;
      const stats = scoreActivity(playerEvents, window, challenge);
      if (!stats.sessionsCount && !stats.confirmedMatches && !(metric === "points" && stats.points)) return null;
      const { courtHours, sessionsCount, confirmedMatches, confirmedWins, completedAt } = stats;
      const score = metricValue(metric, stats);
      const key: RankKey = [score, confirmedWins, courtHours, sessionsCount, completedAt, id];
      return { key, displayName: displayName(account), score, courtHours, sessionsCount, confirmedMatches, confirmedWins, completedAt };
    }));
    const ranked = eligible.filter((row) => row !== null).sort((a, b) => compareRank(a.key, b.key))
      .map((row, index) => ({ ...row, rank: index + 1 }));
    const result = page(ranked, (row) => row.key, compareRank, [actor.id, ...binding], pagination);
    return {
      ...result,
      items: result.items.map(({ displayName, rank, score, courtHours, sessionsCount, confirmedMatches, confirmedWins, completedAt }) => ({
        displayName, rank, score, courtHours, sessionsCount, confirmedMatches, confirmedWins,
        ...(challenge ? { progress: score, completedAt } : {}),
      })),
    };
  };
}
