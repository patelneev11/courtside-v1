import { apiRequest } from "./client";
import { withQuery, type Page, type PageQuery } from "./pagination";

export type CreateActivitySessionInput = {
  startsAt: string;
  endsAt: string;
  distanceMeters?: number | null;
  caloriesBurned?: number | null;
};

export type ActivitySession = {
  id: string;
  startsAt: string;
  endsAt: string;
  distanceMeters: number | null;
  caloriesBurned: number | null;
  createdAt: string;
};

export async function listActivitySessions(token: string, query: PageQuery = {}) {
  return (await apiRequest<Page<ActivitySession>>(withQuery("/sessions", query), { token })).data;
}

export async function getActivitySession(token: string, sessionId: string) {
  return (await apiRequest<ActivitySession>(`/sessions/${encodeURIComponent(sessionId)}`, { token })).data;
}

export async function createActivitySession(token: string, body: CreateActivitySessionInput, idempotencyKey: string) {
  return (await apiRequest<ActivitySession>("/sessions", { token, method: "POST", body, idempotencyKey })).data;
}
