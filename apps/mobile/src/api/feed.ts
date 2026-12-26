import { apiRequest } from "./client";
import { withQuery, type Page, type PageQuery } from "./pagination";

export type FeedPostVisibility = "private" | "community";
export type CreateFeedPostInput = { text: string; visibility?: FeedPostVisibility };
export type FeedPost = {
  id: string;
  authorDisplayName: string;
  text: string;
  visibility: FeedPostVisibility;
  kudosCount: number;
  viewerHasKudos: boolean;
  viewerIsAuthor: boolean;
  commentCount: number;
  createdAt: string;
};

export type CreateFeedCommentInput = { text: string };
export type FeedComment = { id: string; authorDisplayName: string; text: string; createdAt: string };

function postPath(postId: string) {
  return `/feed/posts/${encodeURIComponent(postId)}`;
}

export async function listFeed(token: string, query: PageQuery = {}) {
  return (await apiRequest<Page<FeedPost>>(withQuery("/feed", query), { token })).data;
}

export async function createFeedPost(token: string, body: CreateFeedPostInput, idempotencyKey: string) {
  return (await apiRequest<FeedPost>("/feed", { token, method: "POST", body, idempotencyKey })).data;
}

export async function getFeedPost(token: string, postId: string) {
  return (await apiRequest<FeedPost>(postPath(postId), { token })).data;
}

export async function deleteFeedPost(token: string, postId: string, idempotencyKey: string) {
  await apiRequest(postPath(postId), { token, method: "DELETE", idempotencyKey });
}

export async function addPostKudos(token: string, postId: string, idempotencyKey: string) {
  await apiRequest(`${postPath(postId)}/kudos`, { token, method: "PUT", idempotencyKey });
}

export async function removePostKudos(token: string, postId: string, idempotencyKey: string) {
  await apiRequest(`${postPath(postId)}/kudos`, { token, method: "DELETE", idempotencyKey });
}

export async function listPostComments(token: string, postId: string, query: PageQuery = {}) {
  const path = withQuery(`${postPath(postId)}/comments`, query);
  return (await apiRequest<Page<FeedComment>>(path, { token })).data;
}

export async function createPostComment(token: string, postId: string, body: CreateFeedCommentInput, idempotencyKey: string) {
  const path = `${postPath(postId)}/comments`;
  return (await apiRequest<FeedComment>(path, { token, method: "POST", body, idempotencyKey })).data;
}
