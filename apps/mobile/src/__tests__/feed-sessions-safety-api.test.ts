import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addPostKudos, createFeedPost, createPostComment, deleteFeedPost, getFeedPost, listFeed, listPostComments, removePostKudos,
  type FeedComment, type FeedPost,
} from "../api/feed";
import { createSafetyBlock, createSafetyReport, deleteSafetyBlock, listSafetyBlocks, type CreateSafetyReportInput } from "../api/safety";
import { createActivitySession, getActivitySession, listActivitySessions, type ActivitySession } from "../api/sessions";

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

const token = "test-token";
const emptyPage = { items: [], nextCursor: null };
const query = { cursor: "a+/=", limit: 10 };
const createdAt = "2027-01-02T18:00:00Z";
const bearerHeaders = { Accept: "application/json", Authorization: "Bearer test-token" };

function expectRequest(
  request: number, path: string, method = "GET", idempotencyKey?: string, body?: object,
) {
  const url = new URL(String(fetchMock.mock.calls[request - 1]?.[0]));
  expect(url.pathname + url.search).toBe(`/api/v1${path}`);
  expect(fetchMock).toHaveBeenNthCalledWith(request, url.href,
    expect.objectContaining({
      method,
      headers: {
        ...bearerHeaders,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }));
  if (!body) expect(fetchMock.mock.calls[request - 1]?.[1]).not.toHaveProperty("body");
}

describe("feed API", () => {
  const post: FeedPost = {
    id: "post", authorDisplayName: "Pat", text: "Played today", visibility: "private",
    kudosCount: 0, viewerHasKudos: false, viewerIsAuthor: true, commentCount: 0, createdAt,
  };

  it("returns post pages and empty comment pages with an opaque cursor", async () => {
    const page = { items: [post], nextCursor: "next" };
    fetchMock.mockResolvedValueOnce(Response.json(page)).mockResolvedValueOnce(Response.json(emptyPage));
    await expect(listFeed(token, query)).resolves.toEqual(page);
    await expect(listPostComments(token, "post/id", query)).resolves.toEqual(emptyPage);
    expectRequest(1, "/feed?cursor=a%2B%2F%3D&limit=10");
    expectRequest(2, "/feed/posts/post%2Fid/comments?cursor=a%2B%2F%3D&limit=10");
  });

  it("creates and retrieves posts and submits comments with independent keys", async () => {
    const postInput = { text: post.text };
    const commentInput = { text: "Nice match!" };
    const comment: FeedComment = { ...commentInput, id: "comment", authorDisplayName: "Taylor", createdAt };
    fetchMock.mockResolvedValueOnce(Response.json(post, { status: 201 }))
      .mockResolvedValueOnce(Response.json(post))
      .mockResolvedValueOnce(Response.json(comment, { status: 201 }));
    await expect(createFeedPost(token, postInput, "post-key")).resolves.toEqual(post);
    await expect(getFeedPost(token, "post/id")).resolves.toEqual(post);
    await expect(createPostComment(token, "post/id", commentInput, "comment-key")).resolves.toEqual(comment);
    expectRequest(1, "/feed", "POST", "post-key", postInput);
    expectRequest(2, "/feed/posts/post%2Fid");
    expectRequest(3, "/feed/posts/post%2Fid/comments", "POST", "comment-key", commentInput);
  });

  it("handles bodyless 204 post and kudos writes with idempotency keys", async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    await expect(addPostKudos(token, "post/id", "give-key")).resolves.toBeUndefined();
    await expect(removePostKudos(token, "post/id", "remove-key")).resolves.toBeUndefined();
    await expect(deleteFeedPost(token, "post/id", "delete-key")).resolves.toBeUndefined();
    expectRequest(1, "/feed/posts/post%2Fid/kudos", "PUT", "give-key");
    expectRequest(2, "/feed/posts/post%2Fid/kudos", "DELETE", "remove-key");
    expectRequest(3, "/feed/posts/post%2Fid", "DELETE", "delete-key");
  });

  it("preserves rate-limit information when giving kudos fails", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: "RATE_LIMITED" } }, {
      status: 429, headers: { "Retry-After": "30" },
    }));
    await expect(addPostKudos(token, "post", "give-key")).rejects.toMatchObject({
      status: 429, code: "RATE_LIMITED", retryAfterSeconds: 30,
    });
  });
});

describe("activity session API", () => {
  const input = { startsAt: "2027-01-02T17:00:00Z", endsAt: createdAt, distanceMeters: 0 };
  const session: ActivitySession = { ...input, id: "session", caloriesBurned: null, createdAt };

  it("supports paginated and empty histories with private metrics intact", async () => {
    const page = { items: [session], nextCursor: "next" };
    fetchMock.mockResolvedValueOnce(Response.json(emptyPage)).mockResolvedValueOnce(Response.json(page));
    await expect(listActivitySessions(token)).resolves.toEqual(emptyPage);
    await expect(listActivitySessions(token, query)).resolves.toEqual(page);
    expectRequest(1, "/sessions");
    expectRequest(2, "/sessions?cursor=a%2B%2F%3D&limit=10");
  });

  it("creates and retrieves a session without changing its timestamps or metrics", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(session, { status: 201 })).mockResolvedValueOnce(Response.json(session));
    await expect(createActivitySession(token, input, "session-key")).resolves.toEqual(session);
    await expect(getActivitySession(token, "session/id")).resolves.toEqual(session);
    expectRequest(1, "/sessions", "POST", "session-key", input);
    expectRequest(2, "/sessions/session%2Fid");
  });

  it("surfaces a session write conflict without treating the log as saved", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: "IDEMPOTENCY_IN_PROGRESS" } }, { status: 409 }));
    await expect(createActivitySession(token, input, "session-key")).rejects.toMatchObject({
      status: 409, code: "IDEMPOTENCY_IN_PROGRESS",
    });
  });
});

describe("safety API", () => {
  it("lists block projections, preserving a null label and empty pages", async () => {
    const page = { items: [{ id: "block", displayLabel: null, createdAt }], nextCursor: "next" };
    fetchMock.mockResolvedValueOnce(Response.json(page)).mockResolvedValueOnce(Response.json(emptyPage));
    await expect(listSafetyBlocks(token, query)).resolves.toEqual(page);
    await expect(listSafetyBlocks(token)).resolves.toEqual(emptyPage);
    expectRequest(1, "/safety/blocks?cursor=a%2B%2F%3D&limit=10");
    expectRequest(2, "/safety/blocks");
  });

  it("blocks a post author from context, unblocks by block ID, and reports a comment", async () => {
    const target = { kind: "feed_post", id: "post" } as const;
    const report: CreateSafetyReportInput = { target: { kind: "feed_comment", id: "comment" }, reason: "harassment" };
    fetchMock.mockResolvedValueOnce(Response.json({ id: "block" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ id: "report" }, { status: 201 }));
    await expect(createSafetyBlock(token, target, "block-key")).resolves.toEqual({ id: "block" });
    await expect(deleteSafetyBlock(token, "block/id", "unblock-key")).resolves.toBeUndefined();
    await expect(createSafetyReport(token, report, "report-key")).resolves.toEqual({ id: "report" });
    expectRequest(1, "/safety/blocks", "POST", "block-key", target);
    expectRequest(2, "/safety/blocks/block%2Fid", "DELETE", "unblock-key");
    expectRequest(3, "/safety/reports", "POST", "report-key", report);
  });

  it("surfaces a missing block when unblocking", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: "BLOCK_NOT_FOUND" } }, { status: 404 }));
    await expect(deleteSafetyBlock(token, "block", "unblock-key")).rejects.toMatchObject({
      status: 404, code: "BLOCK_NOT_FOUND",
    });
  });
});
