import { randomUUID } from "node:crypto";
import type { ActivityLog, ActivityStore, Comment, Post, Scope } from "./db/activity-store.js";
import type { AccountRecord } from "./db/types.js";
import { created, noContent, ok, parse, query, requireAdult, route, screenedAdult, type Mutate, type Paginate } from "./phase-http.js";
import { commentInput, leaderboardQuery, pageQuery, postInput, sessionInput, uuid, visibilityInput } from "./schemas/activity.js";
import { ApiError } from "./schemas/auth.js";

function logView({ id, startsAt, endsAt, distanceMeters, caloriesBurned, createdAt }: ActivityLog) {
  return { id, startsAt, endsAt, distanceMeters, caloriesBurned, createdAt };
}
const dateKey = (row: { id: string; createdAt: string }): [number, string] => [Date.parse(row.createdAt), row.id];
const displayName = (account: AccountRecord | null) => account?.name?.trim().slice(0, 120) || "Player";

export function activityRoutes(store: ActivityStore, getAccount: (id: string) => Promise<AccountRecord | null>, mutate: Mutate, page: Paginate) {
  const socialAdult = (actor: AccountRecord) => requireAdult(store, actor, "MINOR_SOCIAL_RESTRICTED");

  async function visibleIdentity(actor: AccountRecord, id: string) {
    if (store.blocked(actor.id, id)) return null;
    const account = id === actor.id ? actor : await getAccount(id);
    return account && !store.blocked(actor.id, id) && screenedAdult(store, account) ? account : null;
  }

  async function lookUpPost(actor: AccountRecord, id: string, communityOnly = false) {
    const post = store.post(id);
    if (post?.visibility === "private" && !communityOnly && post.authorId === actor.id) return { post, author: actor };
    if (post?.visibility === "community") {
      const author = await visibleIdentity(actor, post.authorId);
      if (author && store.post(id) === post) return { post, author };
    }
    throw new ApiError("POST_NOT_FOUND");
  }

  async function visibleComments(actor: AccountRecord, post: Post) {
    const comments = await Promise.all(store.comments(post.id).map(async (comment) => {
      const author = await visibleIdentity(actor, comment.authorId);
      return author && { comment, author };
    }));
    return comments.filter((row) => row !== null)
      .filter(({ author }) => !store.blocked(actor.id, author.id) && screenedAdult(store, author));
  }

  function commentView({ comment, author }: { comment: Comment; author: AccountRecord }) {
    return { id: comment.id, text: comment.text, createdAt: comment.createdAt, authorDisplayName: displayName(author) };
  }

  async function postView(actor: AccountRecord, post: Post, author: AccountRecord) {
    const [kudos, comments] = post.visibility === "community"
      ? await Promise.all([
        Promise.all(store.kudos(post.id).map((id) => visibleIdentity(actor, id))),
        visibleComments(actor, post),
      ]) : [[], []];
    if (store.post(post.id) !== post || (post.visibility === "community" &&
        (store.blocked(actor.id, author.id) || !screenedAdult(store, author)))) throw new ApiError("POST_NOT_FOUND");
    const visibleKudos = kudos.filter((account) => account !== null)
      .filter((account) => !store.blocked(actor.id, account.id) && screenedAdult(store, account));
    return {
      id: post.id, authorDisplayName: displayName(author), text: post.text, visibility: post.visibility,
      kudosCount: visibleKudos.length, viewerHasKudos: visibleKudos.some((account) => account.id === actor.id),
      commentCount: comments.filter(({ author }) => !store.blocked(actor.id, author.id) && screenedAdult(store, author)).length,
      viewerIsAuthor: actor.id === post.authorId, createdAt: post.createdAt,
    };
  }

  return [
    route("GET", "/sessions", ({ actor, url }) => {
      const result = page(store.logs(actor.id), dateKey, -1, [actor.id, "sessions"], parse(pageQuery, query(url)));
      return ok({ ...result, items: result.items.map(logView) });
    }),
    route("POST", "/sessions", async (ctx) => {
      const input = parse(sessionInput, await ctx.readJson());
      return mutate(ctx, input, () => {
        const log: ActivityLog = {
          id: randomUUID(), ownerId: ctx.actor.id, startsAt: input.startsAt, endsAt: input.endsAt,
          distanceMeters: input.distanceMeters ?? null, caloriesBurned: input.caloriesBurned ?? null,
          createdAt: new Date().toISOString(),
        };
        store.createLog(log);
        return created(logView(log), `/api/v1/sessions/${log.id}`);
      }, { authorize: () => {
        if ((input.distanceMeters != null || input.caloriesBurned != null) && !store.hasActivityHealthConsent(ctx.actor.id)) {
          throw new ApiError("CONSENT_REQUIRED");
        }
      } });
    }),
    route("GET", "/sessions/:id", ({ actor }, id) => {
      const log = store.log(parse(uuid, id).toLowerCase());
      if (!log || log.ownerId !== actor.id) throw new ApiError("SESSION_NOT_FOUND");
      return ok(logView(log));
    }),
    route("GET", "/feed", async ({ actor, url }) => {
      const filters = parse(pageQuery, query(url));
      const visible = await Promise.all(store.posts().map(async (post) => {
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
      return mutate(ctx, input, () => {
        const post = { ...input, id: randomUUID(), authorId: ctx.actor.id, createdAt: new Date().toISOString() };
        store.createPost(post);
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
      return mutate(ctx, null, () => {
        store.deletePost(id);
        return noContent;
      }, { limited: true, authorize: (replay) => {
        if (!replay && store.post(id)?.authorId !== ctx.actor.id) throw new ApiError("POST_NOT_FOUND");
      } });
    }),
    ...(["PUT", "DELETE"] as const).map((method) => route(method, "/feed/posts/:id/kudos", async (ctx, rawId) => {
      const id = parse(uuid, rawId).toLowerCase();
      const { post, author } = await lookUpPost(ctx.actor, id, true);
      return mutate(ctx, null, () => {
        store.setKudos(id, ctx.actor.id, method === "PUT");
        return noContent;
      }, { limited: true, authorize: () => {
        if (store.post(id) !== post || store.blocked(ctx.actor.id, author.id) || !screenedAdult(store, author)) {
          throw new ApiError("POST_NOT_FOUND");
        }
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
      const { post, author } = await lookUpPost(ctx.actor, id, true);
      return mutate(ctx, input, () => {
        const comment = { ...input, id: randomUUID(), authorId: ctx.actor.id, createdAt: new Date().toISOString() };
        store.createComment(id, comment);
        return created(commentView({ comment, author: ctx.actor }));
      }, { limited: true, authorize: () => {
        if (store.post(id) !== post || store.blocked(ctx.actor.id, author.id) || !screenedAdult(store, author)) {
          throw new ApiError("POST_NOT_FOUND");
        }
        socialAdult(ctx.actor);
      } });
    }),
    route("GET", "/leaderboards", async ({ actor, url }) => {
      const filters = parse(leaderboardQuery, query(url));
      const scope: Scope = filters.clubId ? { clubId: filters.clubId.toLowerCase(), courtName: filters.courtName }
        : { city: filters.city!, state: filters.state! };
      const ratings = store.ranked(scope);
      if (!ratings) throw new ApiError("LEADERBOARD_SCOPE_NOT_FOUND");
      const eligible = await Promise.all(ratings.map(async (entry) => {
        const account = await visibleIdentity(actor, entry.playerId);
        return account && { ...entry, account };
      }));
      const ranked = eligible.filter((entry) => entry !== null)
        .filter((entry) => store.visible(entry.playerId) && !store.blocked(actor.id, entry.playerId) &&
          screenedAdult(store, entry.account))
        .sort((a, b) => b.courtsideRating - a.courtsideRating || a.playerId.localeCompare(b.playerId))
        .map((entry, index) => ({ ...entry, rank: index + 1 }));
      const result = page(ranked, (row) => [row.courtsideRating, row.playerId], -1, [actor.id, "leaderboard", scope], filters);
      return ok({ ...result, items: result.items.map(({ account, rank, courtsideRating }) =>
        ({ displayName: displayName(account), rank, courtsideRating })) });
    }),
    route("GET", "/leaderboards/me/visibility", ({ actor }) =>
      ok({ visible: screenedAdult(store, actor) && store.visible(actor.id) })),
    route("PUT", "/leaderboards/me/visibility", async (ctx) => {
      const input = parse(visibilityInput, await ctx.readJson());
      return mutate(ctx, input, () => {
        store.setVisible(ctx.actor.id, input.visible);
        return ok(input);
      }, { authorize: () => {
        if (input.visible) requireAdult(store, ctx.actor, "MINOR_LEADERBOARD_RESTRICTED");
      } });
    }),
  ];
}
