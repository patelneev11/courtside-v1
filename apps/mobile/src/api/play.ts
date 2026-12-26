import type { Booking } from "./bookings";
import { withQuery, type Page, type PageQuery } from "./pagination";
import { apiRequest } from "./client";

export type PlayOverview = { leagues: string; matches: string; gauntletRuns: string };
export type League = { id: string; name: string; city: string; state: string; startsAt: string; endsAt: string; currency: string; feeCents: number };
export type LeagueDivision = { id: string; name: string };
export type DivisionStanding = { rank: number; displayName: string; wins: number; losses: number };
export type LeagueEnrollment = Pick<Booking, "id" | "pricing" | "paymentState" | "failureReason" | "retryable" | "paymentAction"> & {
  leagueId: string; divisionId: string | null; status: "pending" | "confirmed" | "failed" | "cancelled";
};

export type MatchPlayer = { userId: string; displayName: string };
export type ScheduleInput = { startsAt: string; endsAt: string; bookingId?: string };
export type ScheduleProposal = Omit<ScheduleInput, "bookingId"> & { id: string; proposedByUserId: string };
export type MatchSetScore = { playerAGames: number; playerBGames: number };
export type SinglesMatch = {
  id: string; source: "league" | "gauntlet"; playerA: MatchPlayer; playerB: MatchPlayer;
  status: "unscheduled" | "scheduled" | "awaiting_confirmation" | "disputed" | "confirmed" | "forfeited";
  scheduledStartsAt: string | null; scheduledEndsAt: string | null; scheduleProposal: ScheduleProposal | null;
  scoreReports: { reportedByUserId: string; reportedAt: string; sets: MatchSetScore[] }[];
  result: { winnerUserId: string; resolution: "dual_confirmation" | "authorized_review" | "forfeit"; resolvedAt: string; sets: MatchSetScore[] } | null;
};
export type GauntletRun = {
  id: string; status: "matching" | "in_progress" | "completed" | "cancelled"; currentMatchId: string | null;
  completedMatches: number; createdAt: string; updatedAt: string;
};

const leaguePath = (id: string) => `/leagues/${encodeURIComponent(id)}`;
const matchPath = (id: string) => `/matches/${encodeURIComponent(id)}`;
const runPath = (id: string) => `/gauntlet/runs/${encodeURIComponent(id)}`;

export async function getPlay(token: string) {
  return (await apiRequest<PlayOverview>("/play", { token })).data;
}
export async function listLeagues(token: string, query: PageQuery & { city?: string; state?: string } = {}) {
  return (await apiRequest<Page<League>>(withQuery("/leagues", query), { token })).data;
}
export async function listDivisions(token: string, leagueId: string, query: PageQuery = {}) {
  return (await apiRequest<Page<LeagueDivision>>(withQuery(`${leaguePath(leagueId)}/divisions`, query), { token })).data;
}
export async function listStandings(token: string, leagueId: string, divisionId: string, query: PageQuery = {}) {
  return (await apiRequest<Page<DivisionStanding>>(withQuery(`${leaguePath(leagueId)}/divisions/${encodeURIComponent(divisionId)}/standings`, query), { token })).data;
}
export async function joinLeague(token: string, leagueId: string, idempotencyKey: string) {
  const { data, location } = await apiRequest<LeagueEnrollment>(`${leaguePath(leagueId)}/enrollments`, { token, method: "POST", idempotencyKey });
  const resource = location?.match(/(?:^|\/)leagues\/([^/]+)\/enrollments\/([a-z\d-]+)$/i);
  return { enrollment: data, enrollmentId: resource?.[1] === encodeURIComponent(leagueId) ? resource[2] : data.id };
}
export async function getEnrollment(token: string, leagueId: string, enrollmentId: string) {
  return (await apiRequest<LeagueEnrollment>(`${leaguePath(leagueId)}/enrollments/${encodeURIComponent(enrollmentId)}`, { token })).data;
}
export async function listMatches(token: string, query: PageQuery = {}) {
  return (await apiRequest<Page<SinglesMatch>>(withQuery("/matches", query), { token })).data;
}
export async function getMatch(token: string, id: string) {
  return (await apiRequest<SinglesMatch>(matchPath(id), { token })).data;
}
export async function proposeSchedule(token: string, id: string, body: ScheduleInput, idempotencyKey: string) {
  return (await apiRequest<SinglesMatch>(`${matchPath(id)}/schedule`, { token, method: "POST", body, idempotencyKey })).data;
}
export async function acceptSchedule(token: string, id: string, proposalId: string, idempotencyKey: string) {
  return (await apiRequest<SinglesMatch>(`${matchPath(id)}/schedule/accept`, { token, method: "POST", body: { proposalId }, idempotencyKey })).data;
}
export async function reportScore(token: string, id: string, sets: MatchSetScore[], idempotencyKey: string) {
  return (await apiRequest<SinglesMatch>(`${matchPath(id)}/score-reports`, { token, method: "POST", body: { sets }, idempotencyKey })).data;
}
export async function listRuns(token: string, query: PageQuery = {}) {
  return (await apiRequest<Page<GauntletRun>>(withQuery("/gauntlet/runs", query), { token })).data;
}
export async function startRun(token: string, idempotencyKey: string) {
  return (await apiRequest<GauntletRun>("/gauntlet/runs", { token, method: "POST", idempotencyKey })).data;
}
export async function getRun(token: string, id: string) {
  return (await apiRequest<GauntletRun>(runPath(id), { token })).data;
}
export async function cancelRun(token: string, id: string, idempotencyKey: string) {
  return (await apiRequest<GauntletRun>(`${runPath(id)}/cancel`, { token, method: "POST", idempotencyKey })).data;
}
