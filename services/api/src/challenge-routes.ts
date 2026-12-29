import type { ActivityStore } from "./db/activity-store.js";
import { challengeView, type ChallengeStore } from "./db/challenge-store.js";
import type { AccountRecord } from "./db/types.js";
import { scoringLeaderboard } from "./leaderboard-ranking.js";
import { noContent, ok, parse, query, requireAdult, route, type Mutate, type Paginate } from "./phase-http.js";
import { pageQuery, uuid } from "./schemas/activity.js";
import { ApiError } from "./schemas/auth.js";
import { challengeQuery } from "./schemas/challenges.js";
import { scoringRules, tieBreakRule } from "./scoring.js";

export function challengeRoutes(store: ChallengeStore, activity: ActivityStore,
  getAccount: (id: string) => Promise<AccountRecord | null>, mutate: Mutate, page: Paginate) {
  const scored = scoringLeaderboard(activity, getAccount, page);
  async function get(id: string) {
    const challenge = await store.get(id);
    if (!challenge) throw new ApiError("CHALLENGE_NOT_FOUND");
    return challenge;
  }

  return [
    route("GET", "/challenges", async ({ actor, url }) => {
      const { cursor, limit, ...filters } = parse(challengeQuery, query(url));
      const now = new Date();
      const result = page(await store.list(filters, now), (row) => [Date.parse(row.startsAt), row.id],
        -1, [actor.id, "challenges", filters], { cursor, limit });
      return ok({ ...result, items: result.items.map((row) => challengeView(row, now)) });
    }),
    route("GET", "/challenges/:id", async (_ctx, rawId) => {
      const challenge = await get(parse(uuid, rawId).toLowerCase());
      return ok({ ...challengeView(challenge, new Date()), scoringRule: scoringRules[challenge.type].rule, tieBreakRule });
    }),
    route("POST", "/challenges/:id/enrollments", (ctx, rawId) => {
      const id = parse(uuid, rawId).toLowerCase();
      return mutate(ctx, null, async () => ok(await store.join(id, ctx.actor.id, new Date())),
        {
          limited: true, authorize: () => requireAdult(ctx.actor, "MINOR_LEADERBOARD_RESTRICTED"),
          restore: async () => {
            const enrollment = await store.enrollment(id, ctx.actor.id);
            return enrollment && ok(enrollment);
          },
        });
    }),
    route("DELETE", "/challenges/:id/enrollments/me", (ctx, rawId) => {
      const id = parse(uuid, rawId).toLowerCase();
      return mutate(ctx, null, async () => {
        await store.leave(id, ctx.actor.id);
        return noContent;
      }, { limited: true, unkeyed: true });
    }),
    route("GET", "/challenges/:id/leaderboard", async ({ actor, url }, rawId) => {
      const id = parse(uuid, rawId).toLowerCase();
      const filters = parse(pageQuery, query(url));
      const challenge = await get(id);
      return ok(await scored(actor, challenge, await store.participants(id), new Date(), filters));
    }),
  ];
}
