import { apiRequest } from "./client";

export type ChallengeUnit = "minutes" | "sessions" | "wins" | "days" | "hours";
export type Challenge = {
  id: string; name: string; scope: "public" | "city" | "club" | "court"; city?: string; courtName?: string;
  type: "court_time_minutes" | "sessions_count" | "verified_wins" | "streak_days" | "club_hours";
  unit: ChallengeUnit; window: "weekly" | "monthly" | "custom"; status: "upcoming" | "active" | "ended";
  startsAt: string; endsAt: string;
};
export type ChallengeEntry = {
  rank: number; playerId: string; displayName: string; score: number; unit: ChallengeUnit;
  achievedAt: string; verifiedActivityCount: number;
};
export type Standings = {
  items: ChallengeEntry[]; nextCursor: string | null; myEntry: ChallengeEntry | null;
  /** Present whenever the viewer is enrolled, ranked or not. */
  myEnrollment: { challengeId: string; joinedAt: string; status: "enrolled" } | null;
};

const challenge = (id: string) => `/challenges/${encodeURIComponent(id)}`;

export async function listChallenges(token: string) {
  return (await apiRequest<{ items: Challenge[] }>("/challenges?status=active&limit=50", { token })).data.items;
}

export async function joinChallenge(token: string, id: string, idempotencyKey: string) {
  await apiRequest(`${challenge(id)}/enrollments`, { token, method: "POST", idempotencyKey });
}

export async function leaveChallenge(token: string, id: string) {
  await apiRequest(`${challenge(id)}/enrollments/me`, { token, method: "DELETE" });
}

export async function getStandings(token: string, id: string) {
  return (await apiRequest<Standings>(`${challenge(id)}/leaderboard?limit=20`, { token })).data;
}
