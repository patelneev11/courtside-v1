import { withQuery, type Page, type PageQuery } from "./pagination";
import { apiRequest } from "./client";
import type { PlayerProfile } from "./profiles";

export type RatingConfidence = PlayerProfile["ratingConfidence"];
export type RatingHistoryEntry = {
  matchId: string; algorithmVersion: string; appliedAt: string; ratingBefore: number;
  ratingAfter: number; ratedMatches: number; confidence: RatingConfidence;
};
export type LeaderboardEntry = { rank: number; displayName: string; courtsideRating: number };
export type LeaderboardScope = { city: string; state: string } | { clubId: string; courtName?: string };
type Visibility = { visible: boolean };

export async function listRatingHistory(token: string, query: PageQuery = {}) {
  return (await apiRequest<Page<RatingHistoryEntry> & { courtsideRating: number; ratingConfidence: RatingConfidence }>(
    withQuery("/profiles/player/me/rating-history", query), { token },
  )).data;
}
export async function listLeaderboard(token: string, scope: LeaderboardScope, query: PageQuery = {}) {
  return (await apiRequest<Page<LeaderboardEntry>>(withQuery("/leaderboards", { ...scope, ...query }), { token })).data;
}
export async function getVisibility(token: string) {
  return (await apiRequest<Visibility>("/leaderboards/me/visibility", { token })).data;
}
export async function setVisibility(token: string, visible: boolean, idempotencyKey: string) {
  return (await apiRequest<Visibility>("/leaderboards/me/visibility", { token, method: "PUT", body: { visible }, idempotencyKey })).data;
}
