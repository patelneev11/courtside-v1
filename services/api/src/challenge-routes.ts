import { randomUUID } from "node:crypto";
import type { ActivityStore } from "./db/activity-store.js";
import { challengeStatus, type ChallengeStore, type ChallengeSummary } from "./db/challenge-store.js";
import type { AccountRecord } from "./db/types.js";
import { challengeScope, scoringLeaderboard } from "./leaderboard-ranking.js";
import { created, noContent, ok, parse, query, route, screenedAdult, type Mutate, type Paginate } from "./phase-http.js";
import { pageQuery, uuid } from "./schemas/activity.js";
import { ApiError } from "./schemas/auth.js";
import { challengeInput, challengeQuery } from "./schemas/challenges.js";
import { challengeWindow, metricValue, scoreActivity } from "./scoring.js";

const requireChallengeAdult = (actor: AccountRecord) => {
  if (!screenedAdult(actor)) throw new ApiError("MINOR_CHALLENGE_RESTRICTED");
};

export function challengeRoutes(store: ChallengeStore, activity: ActivityStore,
  getAccount: (id: string) => Promise<AccountRecord | null>, mutate: Mutate, page: Paginate) {
  const scored = scoringLeaderboard(activity, getAccount, page);
  async function get(id: string, actor: string) {
    const challenge = await store.get(id, actor);
    if (!challenge) throw new ApiError("CHALLENGE_NOT_FOUND");
    return challenge;
  }

  async function view(challenge: ChallengeSummary, actor: AccountRecord, now: Date) {
    const status = challengeStatus(challenge, now);
    if (!challenge.viewerJoined || !screenedAdult(actor) || challenge.metric === "rally_streak") {
      return { ...challenge, status, viewerProgress: 0, viewerCompletedAt: null };
    }
    const window = challengeWindow(challenge, now);
    const scope = challengeScope(challenge);
    const venues = scope ? await activity.scoringVenues(scope, actor.id) : undefined;
    const stats = scoreActivity(await activity.scoringEvents(window, venues, [actor.id], challenge.metric === "points"), window, challenge);
    return { ...challenge, status, viewerProgress: metricValue(challenge.metric, stats), viewerCompletedAt: stats.completedAt };
  }

  return [
    route("GET", "/challenges", async ({ actor, url }) => {
      const { cursor, limit, ...filters } = parse(challengeQuery, query(url));
      const now = new Date();
      const result = page(await store.list(actor.id, filters, now), (row) => [Date.parse(row.startsAt), row.id],
        -1, [actor.id, "challenges", filters], { cursor, limit });
      return ok({ ...result, items: await Promise.all(result.items.map((row) => view(row, actor, now))) });
    }),
    route("POST", "/challenges", async (ctx) => {
      const input = parse(challengeInput, await ctx.readJson());
      return mutate(ctx, input, async () => {
        const now = new Date();
        if (input.clubId && !(await activity.scoringVenues({ clubId: input.clubId }, ctx.actor.id)).length) {
          throw new ApiError("CLUB_NOT_FOUND");
        }
        const challenge = await store.create({
          ...input, id: randomUUID(), createdAt: now.toISOString(), clubId: input.clubId ?? null,
          city: input.city ?? null, state: input.state ?? null,
          description: input.description ?? null, badgeLabel: input.badgeLabel ?? null,
        });
        return created(await view({ ...challenge, viewerJoined: false, participantCount: 0 }, ctx.actor, now),
          `/api/v1/challenges/${challenge.id}`);
      }, { limited: true, authorize: () => requireChallengeAdult(ctx.actor) });
    }),
    route("GET", "/challenges/:id", async ({ actor }, rawId) =>
      ok(await view(await get(parse(uuid, rawId).toLowerCase(), actor.id), actor, new Date()))),
    route("POST", "/challenges/:id/join", (ctx, rawId) => {
      const id = parse(uuid, rawId).toLowerCase();
      return mutate(ctx, null, async () => {
        await store.join(id, ctx.actor.id, new Date());
        return noContent;
      }, { limited: true, authorize: () => requireChallengeAdult(ctx.actor) });
    }),
    route("DELETE", "/challenges/:id/join", (ctx, rawId) => {
      const id = parse(uuid, rawId).toLowerCase();
      return mutate(ctx, null, async () => {
        await store.leave(id, ctx.actor.id);
        return noContent;
      }, { limited: true });
    }),
    route("GET", "/challenges/:id/leaderboard", async ({ actor, url }, rawId) => {
      const id = parse(uuid, rawId).toLowerCase();
      const filters = parse(pageQuery, query(url));
      const challenge = await get(id, actor.id);
      return ok(await scored(actor, challengeWindow(challenge, new Date()), challenge.metric, challengeScope(challenge),
        ["challenge leaderboard", id], filters, { ...challenge, playerIds: await store.participants(id) }));
    }),
  ];
}
