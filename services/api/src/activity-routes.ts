import { randomUUID } from "node:crypto";
import type { ActivityLog, ActivityStore, Comment, Post, Scope } from "./db/activity-store.js";
import type { AccountRecord } from "./db/types.js";
import { displayName, scoringLeaderboard } from "./leaderboard-ranking.js";
import { created, noContent, ok, parse, query, requireAdult, route, screenedAdult, type Mutate, type Paginate } from "./phase-http.js";
import { commentInput, leaderboardQuery, pageQuery, postInput, sessionInput, uuid, visibilityInput } from "./schemas/activity.js";
import { ApiError } from "./schemas/auth.js";
import { activityWindow, SCORING_ALGORITHM_DOC } from "./scoring.js";

function logView({ id, startsAt, endsAt, distanceMeters, caloriesBurned, createdAt }: ActivityLog) {
  return { id, startsAt, endsAt, distanceMeters, caloriesBurned, createdAt };
}
const dateKey = (row: { id: string; createdAt: string }): [number, string] => [Date.parse(row.createdAt), row.id];

export function activityRoutes(store: ActivityStore, getAccount: (id: string) => Promise<AccountRecord | null>, mutate: Mutate, page: Paginate) {
  const socialAdult = (actor: AccountRecord) => requireAdult(actor, "MINOR_SOCIAL_RESTRICTED");
  const scored = scoringLeaderboard(store, getAccount, page);

  async function visibleIdentity(actor: AccountRecord, id: string) {
    if (await store.blocked(actor.id, id)) return null;
    const account = id === actor.id ? actor : await getAccount(id);
    return account && screenedAdult(account) && !await store.blocked(actor.id, id) ? account : null;
  }

  async function lookUpPost(actor: AccountRecord, id: string, communityOnly = false) {
    const post = await store.post(id, actor.id);
    if (post?.visibility === "private" && !communityOnly && post.authorId === actor.id) return { post, author: actor };
    if (post?.visibility === "community") {
      const author = await visibleIdentity(actor, post.authorId);
      if (author && (await store.post(id, actor.id))?.visibility === "community") return { post, author };
    }
    throw new ApiError("POST_NOT_FOUND");
  }

  async function visibleComments(actor: AccountRecord, post: Post) {
    const comments = await Promise.all((await store.comments(post.id, actor.id)).map(async (comment) => {
      const author = await visibleIdentity(actor, comment.authorId);
      return author && { comment, author };
    }));
    return comments.filter((row) => row !== null);
  }

  function commentView({ comment, author }: { comment: Comment; author: AccountRecord }) {
    return { id: comment.id, text: comment.text, createdAt: comment.createdAt, authorDisplayName: displayName(author) };
  }

  async function postView(actor: AccountRecord, post: Post, author: AccountRecord) {
    const [kudos, comments] = post.visibility === "community"
      ? await Promise.all([
        Promise.resolve(store.kudos(post.id, actor.id)).then((ids) => Promise.all(ids.map((id) => visibleIdentity(actor, id)))),
        visibleComments(actor, post),
      ]) : [[], []];
    if ((await store.post(post.id, actor.id))?.visibility !== post.visibility || (post.visibility === "community" &&
        (await store.blocked(actor.id, author.id) || !screenedAdult(author)))) throw new ApiError("POST_NOT_FOUND");
    const visibleKudos = kudos.filter((account) => account !== null);
    return {
      id: post.id, authorDisplayName: displayName(author), text: post.text, visibility: post.visibility,
      kudosCount: visibleKudos.length, viewerHasKudos: visibleKudos.some((account) => account.id === actor.id),
      commentCount: comments.length,
      viewerIsAuthor: actor.id === post.authorId, createdAt: post.createdAt,
    };
  }

  return [
    route("GET", "/sessions", async ({ actor, url }) => {
      const result = page(await store.logs(actor.id), dateKey, -1, [actor.id, "sessions"], parse(pageQuery, query(url)));
      return ok({ ...result, items: result.items.map(logView) });
    }),
    route("POST", "/sessions", async (ctx) => {
      const input = parse(sessionInput, await ctx.readJson());
      return mutate(ctx, input, async () => {
        const log: ActivityLog = {
          id: randomUUID(), ownerId: ctx.actor.id, startsAt: input.startsAt, endsAt: input.endsAt,
          distanceMeters: input.distanceMeters ?? null, caloriesBurned: input.caloriesBurned ?? null,
          createdAt: new Date().toISOString(),
        };
        const saved = await store.createLog(log, input.bookingId?.toLowerCase());
        return created(logView(saved), `/api/v1/sessions/${saved.id}`);
      }, { referenceOnly: true, restore: async (receipt) => {
        const log = await store.log(receipt.location!.split("/").at(-1)!, ctx.actor.id);
        if (!log) throw new ApiError("SESSION_NOT_FOUND");
        return { ...receipt, body: logView(log) };
      }, authorize: async () => {
        if ((input.distanceMeters != null || input.caloriesBurned != null) && !await store.hasActivityHealthConsent(ctx.actor.id)) {
          throw new ApiError("CONSENT_REQUIRED");
        }
      } });
    }),
    route("GET", "/sessions/:id", async ({ actor }, id) => {
      const log = await store.log(parse(uuid, id).toLowerCase(), actor.id);
      if (!log || log.ownerId !== actor.id) throw new ApiError("SESSION_NOT_FOUND");
      return ok(logView(log));
    }),
    route("GET", "/feed", async ({ actor, url }) => {
      const filters = parse(pageQuery, query(url));
      const visible = await Promise.all((await store.posts(actor.id)).map(async (post) => {
        try {
          const { author } = await lookUpPost(actor, post.id);
          return await postView(actor, post, author);
        } catch (error) {
          if (error instanceof ApiError && error.code === "POST_NOT_FOUND") return null;
          throw error;
        }
      }));
      return ok(page(visible.filter((post) => post !== null), dateKey, -1, [actor.id, "feed"], filters));
    }),
    route("POST", "/feed", async (ctx) => {
      const input = parse(postInput, await ctx.readJson());
      return mutate(ctx, input, async () => {
        const post = await store.createPost({ ...input, id: randomUUID(), authorId: ctx.actor.id, createdAt: new Date().toISOString() });
        return created({
          ...input, id: post.id, authorDisplayName: displayName(ctx.actor), createdAt: post.createdAt,
          kudosCount: 0, viewerHasKudos: false, viewerIsAuthor: true, commentCount: 0,
        }, `/api/v1/feed/posts/${post.id}`);
      }, { limited: true, authorize: () => { if (input.visibility === "community") socialAdult(ctx.actor); } });
    }),
    route("GET", "/feed/posts/:id", async ({ actor }, id) => {
      const { post, author } = await lookUpPost(actor, parse(uuid, id).toLowerCase());
      return ok(await postView(actor, post, author));
    }),
    route("DELETE", "/feed/posts/:id", (ctx, rawId) => {
      const id = parse(uuid, rawId).toLowerCase();
      return mutate(ctx, null, async () => {
        await store.deletePost(id, ctx.actor.id);
        return noContent;
      }, { limited: true, authorize: async (replay) => {
        if (!replay && (await store.post(id, ctx.actor.id))?.authorId !== ctx.actor.id) throw new ApiError("POST_NOT_FOUND");
      } });
    }),
    ...(["PUT", "DELETE"] as const).map((method) => route(method, "/feed/posts/:id/kudos", async (ctx, rawId) => {
      const id = parse(uuid, rawId).toLowerCase();
      return mutate(ctx, null, async () => {
        await store.setKudos(id, ctx.actor.id, method === "PUT");
        return noContent;
      }, { limited: true, authorize: async () => {
        await lookUpPost(ctx.actor, id, true);
        if (method === "PUT") socialAdult(ctx.actor);
      } });
    })),
    route("GET", "/feed/posts/:id/comments", async ({ actor, url }, id) => {
      const filters = parse(pageQuery, query(url));
      const { post } = await lookUpPost(actor, parse(uuid, id).toLowerCase(), true);
      const comments = await visibleComments(actor, post);
      await lookUpPost(actor, post.id, true);
      return ok(page(comments.map(commentView), dateKey, 1, [actor.id, "comments", post.id], filters));
    }),
    route("POST", "/feed/posts/:id/comments", async (ctx, rawId) => {
      const id = parse(uuid, rawId).toLowerCase();
      const input = parse(commentInput, await ctx.readJson());
      return mutate(ctx, input, async () => {
        const comment = await store.createComment(id, { ...input, id: randomUUID(), authorId: ctx.actor.id, createdAt: new Date().toISOString() });
        return created(commentView({ comment, author: ctx.actor }));
      }, { limited: true, authorize: async () => {
        await lookUpPost(ctx.actor, id, true);
        socialAdult(ctx.actor);
      } });
    }),
    route("GET", "/leaderboards/scoring", () => ok(SCORING_ALGORITHM_DOC)),
    route("GET", "/leaderboards", async ({ actor, url }) => {
      const filters = parse(leaderboardQuery, query(url));
      const scope: Scope = filters.clubId ? { clubId: filters.clubId.toLowerCase(), courtName: filters.courtName }
        : { city: filters.city!, state: filters.state! };
      if (filters.metric !== "elo") {
        const window = activityWindow(filters.window, new Date());
        return ok(await scored(actor, window, filters.metric, scope,
          ["activity leaderboard", scope, filters.metric, filters.window, window.start.toISOString()], filters));
      }
      const ratings = await store.ranked(scope, actor.id);
      if (!ratings) throw new ApiError("LEADERBOARD_SCOPE_NOT_FOUND");
      const eligible = await Promise.all(ratings.map(async (entry) => {
        const account = await visibleIdentity(actor, entry.playerId);
        return account && await store.visible(entry.playerId) && !await store.blocked(actor.id, entry.playerId) && { ...entry, account };
      }));
      const ranked = eligible.filter((entry) => entry !== null && entry !== false)
        .sort((a, b) => b.courtsideRating - a.courtsideRating || a.playerId.localeCompare(b.playerId))
        .map((entry, index) => ({ ...entry, rank: index + 1 }));
      const result = page(ranked, (row) => [row.courtsideRating, row.playerId], -1, [actor.id, "leaderboard", scope], filters);
      return ok({ ...result, items: result.items.map(({ account, rank, courtsideRating }) =>
        ({ displayName: displayName(account), rank, courtsideRating })) });
    }),
    route("GET", "/leaderboards/me/visibility", async ({ actor }) =>
      ok({ visible: screenedAdult(actor) && await store.visible(actor.id) })),
    route("PUT", "/leaderboards/me/visibility", async (ctx) => {
      const input = parse(visibilityInput, await ctx.readJson());
      return mutate(ctx, input, async () => {
        await store.setVisible(ctx.actor.id, input.visible);
        return ok(input);
      }, { authorize: () => {
        if (input.visible) requireAdult(ctx.actor, "MINOR_LEADERBOARD_RESTRICTED");
      } });
    }),
  ];
}
