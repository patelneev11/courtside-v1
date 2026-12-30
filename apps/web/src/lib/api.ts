import { parseClipFeedback, parseClipPlayback } from "./ai-coach";
import { AuthError, request, type Role } from "./auth";
import type {
  CreatePublicCourtCheckInInput, CreatePublicCourtRunInput, PublicCourtCheckInResult, PublicCourtMatchmakingPage,
  PublicCourtMatchmakingPreferences, PublicCourtRun, PublicCourtRunPage,
} from "./public-courts";

export type { ClipFeedback, ClipHudFrame, ClipStrokeMarker } from "./ai-coach";

type Timestamps = { createdAt: string; updatedAt: string };
export type Account = Timestamps & {
  id: string; email: string; emailVerified: string | null; roles: (Role | "admin")[];
  name: string | null; image: string | null; isMinor: boolean;
};
export type PlayerTier = "qualis" | "masters" | "grand_slam";
export type CoachTier = "starter_coach" | "tour_pro_coach";
type PlayerFields = {
  displayName: string | null; selfReportedUtr: number | null; selfReportedNtrp: number | null;
  dominantHand: "right" | "left" | "ambidextrous" | null;
  backhandStyle: "one_handed" | "two_handed" | null;
  preferredSurface: "hard" | "clay" | "grass" | "indoor" | "any" | null;
  homeCity: string | null; homeState: string | null; homeZip: string | null; homeRadiusMiles: number | null;
};
export type SkillBand = "3.0" | "3.5" | "4.0" | "4.5";
export type PlayerInput = Partial<PlayerFields> & { provisionalSkillBand?: SkillBand };
export type PlayerProfile = PlayerFields & Timestamps & {
  userId: string; courtsideRating: number; ratingConfidence: "provisional" | "established"; subscriptionTier: PlayerTier;
};
type CoachFields = {
  displayName: string | null; bio: string | null; certifications: string[]; playingBackground: string | null;
  hourlyRateCents: number | null; homeCity: string | null; homeState: string | null;
};
export type CoachInput = Partial<CoachFields & { isPublic: boolean }>;
export type PublicCoach = CoachFields & { userId: string };
export type CoachProfile = PublicCoach & Timestamps & {
  isPublic: boolean; subscriptionTier: CoachTier; stripeConnectAccountId?: string | null;
};
type Billing = { provider: "stripe_billing" | "apple_app_store" | "google_play" | null; trialEndsAt: string | null };
export type Entitlements = {
  playerMembership: { tier: PlayerTier; billing: Billing } | null;
  coachMembership: { tier: CoachTier; billing: Billing } | null;
  grantedEntitlements: string[];
};
export type Club = {
  id: string; name: string; city: string; state: string; timezone: string; bookingMode: "integrated" | "external_link";
  capabilities: { supportsHold: boolean; supportsCancel: boolean; supportsWebhooks: boolean };
  externalBookingUrl: string | null;
};
type Window = { startsAt: string; endsAt: string };
type Price = { currency: string; priceCents: number };
export type CourtSlot = Window & Price & { slotRef: string; courtName: string; timezone: string };
export type CoachSlot = Window & Price & { slotRef: string; durationMinutes: number; bookable: true };
export type ClassSession = Window & Price & { id: string; coachUserId: string; name: string; timezone: string };
export type BookingInput =
  | { kind: "court"; clubId: string; slotRef: string }
  | ({ kind: "lesson"; coachUserId: string; slotRef?: string } & Window)
  | { kind: "class"; classId: string };
export type Booking = Window & Timestamps & {
  id: string; item: BookingInput; timezone: string;
  status: "pending" | "confirmed" | "cancellation_pending" | "cancelled" | "failed";
  pricing: { currency: string; subtotalCents: number; feeCents: number; totalCents: number };
  paymentState: "not_required" | "requires_action" | "processing" | "succeeded" | "failed" | "canceled" | "refunded";
  failureReason: "payment_declined" | "card_expired" | "payment_requires_action_timeout" | "provider_rejected" | "hold_expired" | "internal_error" | null;
  retryable: boolean;
  paymentAction: { clientSecret: string } | null;
};
export type CreateActivitySessionInput = Window & { distanceMeters?: number | null; caloriesBurned?: number | null };
export type ActivitySession = Window & { id: string; distanceMeters: number | null; caloriesBurned: number | null; createdAt: string };
export type FeedVisibility = "private" | "community";
export type CreateFeedPostInput = { text: string; visibility?: FeedVisibility };
export type FeedPost = {
  id: string; authorDisplayName: string; text: string; visibility: FeedVisibility; kudosCount: number;
  viewerHasKudos: boolean; viewerIsAuthor: boolean; commentCount: number; createdAt: string;
};
export type CreateFeedCommentInput = { text: string };
export type FeedComment = CreateFeedCommentInput & { id: string; authorDisplayName: string; createdAt: string };
export type PlayOverview = { leagues: string; matches: string; gauntletRuns: string };
export type League = Window & { id: string; name: string; city: string; state: string; currency: string; feeCents: number };
export type LeagueDivision = { id: string; name: string };
export type DivisionStanding = { rank: number; displayName: string; wins: number; losses: number };
export type LeagueEnrollment = Pick<Booking, "pricing" | "paymentState" | "failureReason" | "retryable" | "paymentAction"> & {
  id: string; leagueId: string; divisionId: string | null;
  status: "pending" | "confirmed" | "failed" | "cancelled";
};
export type MatchPlayer = { userId: string; displayName: string };
export type ProposeMatchScheduleInput = Window & { bookingId?: string };
export type AcceptMatchScheduleInput = { proposalId: string };
export type MatchScheduleProposal = Window & { id: string; proposedByUserId: string };
export type MatchSetScore = { playerAGames: number; playerBGames: number };
export type ReportMatchScoreInput = { sets: MatchSetScore[] };
export type MatchScoreReport = { reportedByUserId: string; reportedAt: string; sets: MatchSetScore[] };
export type MatchResult = {
  winnerUserId: string; resolution: "dual_confirmation" | "authorized_review" | "forfeit";
  resolvedAt: string; sets: MatchSetScore[];
};
export type SinglesMatch = {
  id: string; source: "league" | "gauntlet"; playerA: MatchPlayer; playerB: MatchPlayer;
  status: "unscheduled" | "scheduled" | "awaiting_confirmation" | "disputed" | "confirmed" | "forfeited";
  scheduledStartsAt: string | null; scheduledEndsAt: string | null;
  scheduleProposal: MatchScheduleProposal | null; scoreReports: MatchScoreReport[]; result: MatchResult | null;
};
export type GauntletRun = Timestamps & {
  id: string; status: "matching" | "in_progress" | "completed" | "cancelled"; currentMatchId: string | null; completedMatches: number;
};
export type RatingHistoryEntry = {
  matchId: string; algorithmVersion: string; appliedAt: string; ratingBefore: number; ratingAfter: number;
  ratedMatches: number; confidence: PlayerProfile["ratingConfidence"];
};
export type RatingHistoryPage = Page<RatingHistoryEntry> & Pick<PlayerProfile, "courtsideRating" | "ratingConfidence">;
export type LeaderboardEntry = { rank: number; displayName: string; courtsideRating: number };
export type LeaderboardVisibilityInput = { visible: boolean };
export type LeaderboardVisibility = LeaderboardVisibilityInput;
export type Page<T> = { items: T[]; nextCursor: string | null };
export type CreateClipUploadInput = { contentType: string; sizeBytes: number };
export type ClipUpload = { id: string; uploadUrl: string; contentType: string; expiresAt: string };
export type ClipJob = {
  id: string; uploadId: string; status: "queued" | "running" | "succeeded" | "failed" | "expired";
  admittedAt: string; deadlineAt: string; finishedAt: string | null;
  failureCode: "ANALYSIS_FAILED" | "DEADLINE_EXCEEDED" | "CONSENT_REVOKED" | null;
};
type Pagination = { cursor?: string; limit?: number };
type Location = { city?: string; state?: string };
export type SafetyTarget = { kind: "profile" | "feed_post" | "gauntlet_run" | "match"; id: string };
export type CreateSafetyReportInput = {
  target: SafetyTarget; reason: "harassment" | "unsafe_conduct" | "inappropriate_content" | "other"; details?: string;
};
export type LeaderboardQuery = Pagination & (
  | { city: string; state: string; clubId?: never; courtName?: never }
  | { clubId: string; courtName?: string; city?: never; state?: never }
);

async function get<T>(path: string, query?: Record<string, string | number | undefined>, credentials?: RequestCredentials): Promise<T> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  return (await request(params.size ? `${path}?${params}` : path, { cache: "no-store", ...(credentials && { credentials }) })).json();
}

type WriteKey = string | (() => string);

async function write(path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", body?: object, writeKey?: WriteKey,
  credentials?: RequestCredentials) {
  const { csrfToken } = await get<{ csrfToken: string | null }>("/auth/session", undefined, credentials);
  if (typeof csrfToken !== "string" || !csrfToken) throw new AuthError("CSRF_INVALID", 403);
  const idempotencyKey = typeof writeKey === "function" ? writeKey() : writeKey;
  return request(path, {
    method,
    ...(credentials && { credentials }),
    headers: {
      "X-CSRF-Token": csrfToken,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(idempotencyKey === undefined ? {} : { "Idempotency-Key": idempotencyKey }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function writeJson<T>(...args: Parameters<typeof write>): Promise<T> {
  return (await write(...args)).json();
}

const byId = (path: string, id: string) => `${path}/${encodeURIComponent(id)}`;
const courtPath = (id: string) => byId("/public-courts", id);
const courtRunPath = (courtId: string, runId: string) => byId(`${courtPath(courtId)}/runs`, runId);
const courtPreferencesPath = "/public-courts/me/matchmaking-preferences";
const courtWriteKey = () => crypto.randomUUID();

export const publicCourtActivity = {
  checkIn: (id: string, input: CreatePublicCourtCheckInInput, idempotencyKey?: string) =>
    writeJson<PublicCourtCheckInResult>(`${courtPath(id)}/check-ins`, "POST", input, idempotencyKey ?? courtWriteKey, "include"),
  listRuns: (id: string, query?: Pagination) => get<PublicCourtRunPage>(`${courtPath(id)}/runs`, query, "include"),
  createRun: (id: string, input: CreatePublicCourtRunInput, idempotencyKey?: string) =>
    writeJson<PublicCourtRun>(`${courtPath(id)}/runs`, "POST", input, idempotencyKey ?? courtWriteKey, "include"),
  joinRun: (id: string, runId: string, idempotencyKey?: string) =>
    writeJson<PublicCourtRun>(`${courtRunPath(id, runId)}/join`, "POST", undefined, idempotencyKey ?? courtWriteKey, "include"),
  leaveRun: async (id: string, runId: string) => { await write(`${courtRunPath(id, runId)}/join`, "DELETE", undefined, undefined, "include"); },
  findPartners: (id: string, query?: Pagination & { runId?: string }) =>
    get<PublicCourtMatchmakingPage>(`${courtPath(id)}/matchmaking`, query, "include"),
  getPreferences: () => get<PublicCourtMatchmakingPreferences>(courtPreferencesPath, undefined, "include"),
  savePreferences: (input: PublicCourtMatchmakingPreferences) =>
    writeJson<PublicCourtMatchmakingPreferences>(courtPreferencesPath, "PUT", input, undefined, "include"),
};

export async function uploadAiCoachClip(upload: ClipUpload, file: Blob, signal: AbortSignal, onProgress: (percent: number) => void) {
  const url = new URL(upload.uploadUrl);
  if (!upload.uploadUrl.startsWith("https://") || url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid clip upload URL");
  signal.throwIfAborted();
  if (url.origin === window.location.origin) {
    const result = await fetch(url, {
      method: "PUT", body: file, headers: { "Content-Type": upload.contentType }, credentials: "omit", signal,
    });
    if (!result.ok) throw new Error("Clip upload failed");
    return;
  }
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const failed = () => reject(new Error("Clip upload failed"));
    xhr.open("PUT", url.href);
    xhr.withCredentials = false;
    xhr.setRequestHeader("Content-Type", upload.contentType);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.round(100 * event.loaded / event.total));
    };
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve() : failed();
    xhr.onerror = failed;
    xhr.onabort = () => reject(signal.reason);
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    try { xhr.send(file); } catch (error) {
      signal.removeEventListener("abort", abort);
      reject(error);
    }
  });
}

export const api = {
  grantAiCoachConsent: async (input: { policyVersion: string; video: true; health: true }, key: string) => {
    await write("/ai-coach/consent", "PUT", input, key);
  },
  revokeAiCoachConsent: async (key: string) => {
    await write("/ai-coach/consent", "DELETE", undefined, key);
  },
  createAiCoachClipUpload: (input: CreateClipUploadInput, key: string) =>
    writeJson<ClipUpload>("/ai-coach/clips/uploads", "POST", input, key),
  deleteAiCoachClip: async (id: string, key: string) => {
    await write(byId("/ai-coach/clips", id), "DELETE", undefined, key);
  },
  createAiCoachClipJob: (input: { uploadId: string }, key: string) =>
    writeJson<{ jobId: string }>("/ai-coach/jobs", "POST", input, key),
  getAiCoachClipJob: (id: string) => get<ClipJob>(byId("/ai-coach/jobs", id)),
  deleteAiCoachClipJob: async (id: string, key: string) => {
    await write(byId("/ai-coach/jobs", id), "DELETE", undefined, key);
  },
  getAiCoachClipFeedback: async (id: string) => parseClipFeedback(await get<unknown>(`${byId("/ai-coach/jobs", id)}/feedback`)),
  renewAiCoachClipPlayback: async (uploadId: string) =>
    parseClipPlayback(await get<unknown>(`${byId("/ai-coach/clips", uploadId)}/playback`)),
  me: () => get<Account>("/me"),
  updateMe: (input: { name?: string | null; image?: string | null }) => writeJson<Account>("/me", "PATCH", input),
  entitlements: () => get<Entitlements>("/me/entitlements"),
  player: () => get<PlayerProfile>("/profiles/player/me"),
  savePlayer: (input: PlayerInput) => writeJson<PlayerProfile>("/profiles/player/me", "PUT", input),
  coach: () => get<CoachProfile>("/profiles/coach/me"),
  saveCoach: (input: CoachInput) => writeJson<CoachProfile>("/profiles/coach/me", "PUT", input),
  coaches: (query?: Pagination & Location) => get<Page<PublicCoach>>("/coaches", query),
  publicCoach: (id: string) => get<PublicCoach>(byId("/coaches", id)),
  coachAvailability: (id: string, query: Window & Pagination) =>
    get<Page<CoachSlot> & { timezone: string }>(`${byId("/coaches", id)}/availability`, query),
  clubs: (query?: Pagination & Location) => get<Page<Club>>("/clubs", query),
  clubAvailability: (id: string, query: Window & Pagination) =>
    get<Page<CourtSlot>>(`${byId("/clubs", id)}/availability`, query),
  classes: (query?: Pagination) => get<Page<ClassSession>>("/classes", query),
  joinClassByCode: (code: string, key: WriteKey) => writeJson<Booking>("/classes/join-by-code", "POST", { code }, key),
  bookings: (query?: Pagination) => get<Page<Booking>>("/bookings", query),
  createBooking: (input: BookingInput, key: WriteKey) => writeJson<Booking>("/bookings", "POST", input, key),
  booking: (id: string) => get<Booking>(byId("/bookings", id)),
  cancelBooking: (id: string, key: WriteKey) => writeJson<Booking>(`${byId("/bookings", id)}/cancel`, "POST", undefined, key),
  sessions: (query?: Pagination) => get<Page<ActivitySession>>("/sessions", query),
  createSession: (input: CreateActivitySessionInput, key: WriteKey) => writeJson<ActivitySession>("/sessions", "POST", input, key),
  session: (id: string) => get<ActivitySession>(byId("/sessions", id)),
  feed: (query?: Pagination) => get<Page<FeedPost>>("/feed", query),
  createFeedPost: (input: CreateFeedPostInput, key: WriteKey) => writeJson<FeedPost>("/feed", "POST", input, key),
  feedPost: (id: string) => get<FeedPost>(byId("/feed/posts", id)),
  deleteFeedPost: async (id: string, key: WriteKey) => { await write(byId("/feed/posts", id), "DELETE", undefined, key); },
  giveFeedKudos: async (id: string, key: WriteKey) => { await write(`${byId("/feed/posts", id)}/kudos`, "PUT", undefined, key); },
  removeFeedKudos: async (id: string, key: WriteKey) => { await write(`${byId("/feed/posts", id)}/kudos`, "DELETE", undefined, key); },
  feedComments: (id: string, query?: Pagination) => get<Page<FeedComment>>(`${byId("/feed/posts", id)}/comments`, query),
  createFeedComment: (id: string, input: CreateFeedCommentInput, key: WriteKey) =>
    writeJson<FeedComment>(`${byId("/feed/posts", id)}/comments`, "POST", input, key),
  play: () => get<PlayOverview>("/play"),
  leagues: (query?: Pagination & Location) => get<Page<League>>("/leagues", query),
  leagueDivisions: (leagueId: string, query?: Pagination) =>
    get<Page<LeagueDivision>>(`${byId("/leagues", leagueId)}/divisions`, query),
  divisionStandings: (leagueId: string, divisionId: string, query?: Pagination) =>
    get<Page<DivisionStanding>>(`${byId(`${byId("/leagues", leagueId)}/divisions`, divisionId)}/standings`, query),
  createLeagueEnrollment: (leagueId: string, key: WriteKey) =>
    writeJson<LeagueEnrollment>(`${byId("/leagues", leagueId)}/enrollments`, "POST", undefined, key),
  leagueEnrollment: (leagueId: string, leagueEnrollmentId: string) =>
    get<LeagueEnrollment>(byId(`${byId("/leagues", leagueId)}/enrollments`, leagueEnrollmentId)),
  matches: (query?: Pagination) => get<Page<SinglesMatch>>("/matches", query),
  match: (matchId: string) => get<SinglesMatch>(byId("/matches", matchId)),
  proposeMatchSchedule: (matchId: string, input: ProposeMatchScheduleInput, key: WriteKey) =>
    writeJson<SinglesMatch>(`${byId("/matches", matchId)}/schedule`, "POST", input, key),
  acceptMatchSchedule: (matchId: string, input: AcceptMatchScheduleInput, key: WriteKey) =>
    writeJson<SinglesMatch>(`${byId("/matches", matchId)}/schedule/accept`, "POST", input, key),
  reportMatchScore: (matchId: string, input: ReportMatchScoreInput, key: WriteKey) =>
    writeJson<SinglesMatch>(`${byId("/matches", matchId)}/score-reports`, "POST", input, key),
  gauntletRuns: (query?: Pagination) => get<Page<GauntletRun>>("/gauntlet/runs", query),
  gauntletRun: (gauntletRunId: string) => get<GauntletRun>(byId("/gauntlet/runs", gauntletRunId)),
  createGauntletRun: (key: WriteKey) => writeJson<GauntletRun>("/gauntlet/runs", "POST", undefined, key),
  cancelGauntletRun: (gauntletRunId: string, key: WriteKey) =>
    writeJson<GauntletRun>(`${byId("/gauntlet/runs", gauntletRunId)}/cancel`, "POST", undefined, key),
  ratingHistory: (query?: Pagination) => get<RatingHistoryPage>("/profiles/player/me/rating-history", query),
  leaderboards: (query: LeaderboardQuery) => get<Page<LeaderboardEntry>>("/leaderboards", query),
  leaderboardVisibility: () => get<LeaderboardVisibility>("/leaderboards/me/visibility"),
  setLeaderboardVisibility: (input: LeaderboardVisibilityInput, key: WriteKey) =>
    writeJson<LeaderboardVisibility>("/leaderboards/me/visibility", "PUT", input, key),
  createSafetyBlock: (target: SafetyTarget, key: WriteKey) => writeJson<{ id: string }>("/safety/blocks", "POST", target, key),
  createSafetyReport: (input: CreateSafetyReportInput, key: WriteKey) =>
    writeJson<{ id: string }>("/safety/reports", "POST", input, key),
  logout: async () => { await write("/auth/logout", "POST"); },
};
