import type { ActivityStore, Scope } from "./db/activity-store.js";
import type { Challenge } from "./db/challenge-store.js";
import type { AccountRecord } from "./db/types.js";
import { screenedAdult, type Paginate } from "./phase-http.js";
import { compareRank, scoreActivity, scoringRules, type RankKey, type ScoringEvent } from "./scoring.js";

export const displayName = (account: Pick<AccountRecord, "name"> | null) => account?.name?.trim().slice(0, 120) || "Player";

function challengeScope(challenge: Challenge): Scope | undefined {
  if (challenge.scope === "club") return { clubId: challenge.clubId };
  if (challenge.scope === "court") return { clubId: challenge.clubId, courtName: challenge.courtName };
  if (challenge.scope === "city") return { city: challenge.city, state: challenge.state };
}

export function scoringLeaderboard(store: ActivityStore, getAccount: (id: string) => Promise<AccountRecord | null>, page: Paginate) {
  return async (actor: AccountRecord, challenge: Challenge, participants: { playerId: string; joinedAt: Date }[], now: Date,
    pagination: { cursor?: string; limit: number }) => {
    const scope = challengeScope(challenge);
    const venues = scope ? await store.scoringVenues(scope, actor.id) : undefined;
    const window = { start: new Date(challenge.startsAt), end: new Date(challenge.endsAt) };
    const events = await store.scoringEvents(window, challenge.type, venues, participants.map(({ playerId }) => playerId), actor.id);
    const byPlayer = new Map<string, ScoringEvent[]>();
    for (const event of events) {
      const existing = byPlayer.get(event.playerId);
      if (existing) existing.push(event);
      else byPlayer.set(event.playerId, [event]);
    }
    const eligible = await Promise.all(participants.filter(({ playerId }) => byPlayer.has(playerId)).map(async ({ playerId, joinedAt }) => {
      const { score, achievedAt, verifiedActivityCount } = scoreActivity(byPlayer.get(playerId) ?? [], challenge.type, window, joinedAt, now);
      if (!achievedAt || score <= 0) return null;
      const account = store.scoringNames ? null : playerId === actor.id ? actor : await getAccount(playerId);
      if (!store.scoringNames && (!account || !screenedAdult(account))) return null;
      const key: RankKey = [score, Date.parse(achievedAt), verifiedActivityCount, playerId];
      return { key, playerId, displayName: displayName(account), score, unit: scoringRules[challenge.type].unit,
        achievedAt, verifiedActivityCount };
    }));
    const ranked = eligible.filter((row) => row !== null).sort((a, b) => compareRank(a.key, b.key))
      .map((entry, index) => ({ ...entry, rank: index + 1 }));
    const result = page(ranked, (row) => row.key, compareRank, [actor.id, "challenge leaderboard", challenge.id], pagination);
    const myEntry = ranked.find((row) => row.playerId === actor.id);
    const names = await store.scoringNames?.([...new Set([...result.items, ...(myEntry ? [myEntry] : [])].map((row) => row.playerId))]);
    const view = ({ rank, playerId, displayName: name, score, unit, achievedAt, verifiedActivityCount }: typeof ranked[number]) =>
      ({ rank, playerId, displayName: names ? displayName({ name: names.get(playerId) ?? null }) : name,
        score, unit, achievedAt, verifiedActivityCount });
    return { items: result.items.map(view), nextCursor: result.nextCursor, myEntry: myEntry ? view(myEntry) : null };
  };
}
