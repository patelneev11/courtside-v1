import { AuthError, request, type Role } from "./auth";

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
export type Page<T> = { items: T[]; nextCursor: string | null };
export type CreateClipUploadInput = { contentType: string; sizeBytes: number };
export type ClipUpload = { id: string; uploadUrl: string; contentType: string; expiresAt: string };
export type ClipJob = {
  id: string; uploadId: string; status: "queued" | "running" | "succeeded" | "failed" | "expired";
  admittedAt: string; deadlineAt: string; finishedAt: string | null;
  failureCode: "ANALYSIS_FAILED" | "DEADLINE_EXCEEDED" | "CONSENT_REVOKED" | null;
};
export type ClipHudFrame = {
  offsetMs: number; points: { landmark: string; x: number; y: number }[];
  angles: { joint: string; degrees: number }[]; racketHeadSpeedMps: number | null;
};
export type ClipStrokeMarker = { offsetMs: number; phase: "unit_turn" | "contact" | "follow_through" };
export type ClipFeedback = {
  jobId: string; summary: string; recommendations: string[]; playbackUrl: string; playbackExpiresAt: string;
  hud: { durationMs: number; frames: ClipHudFrame[]; markers: ClipStrokeMarker[] };
};
type Pagination = { cursor?: string; limit?: number };
type Location = { city?: string; state?: string };

async function get<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  return (await request(params.size ? `${path}?${params}` : path, { cache: "no-store" })).json();
}

type WriteKey = string | (() => string);

async function write(path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", body?: object, writeKey?: WriteKey) {
  const { csrfToken } = await get<{ csrfToken: string | null }>("/auth/session");
  if (typeof csrfToken !== "string" || !csrfToken) throw new AuthError("CSRF_INVALID", 403);
  const idempotencyKey = typeof writeKey === "function" ? writeKey() : writeKey;
  return request(path, {
    method,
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
  getAiCoachClipFeedback: (id: string) => get<ClipFeedback>(`${byId("/ai-coach/jobs", id)}/feedback`),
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
  cancelBooking: (id: string, key: string) => writeJson<Booking>(`${byId("/bookings", id)}/cancel`, "POST", undefined, key),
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
  logout: async () => { await write("/auth/logout", "POST"); },
};
