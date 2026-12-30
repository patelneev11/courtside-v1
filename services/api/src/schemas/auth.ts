import { z } from "zod";

const emailPattern = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i;
export const email = z.string().trim().max(254).pipe(z.email({ pattern: emailPattern })).transform((value) => value.toLowerCase());

const credentials = z.object({
  email,
  password: z.string().min(1).max(128),
});

export const logIn = credentials.extend({
  transport: z.enum(["cookie", "bearer"]),
}).strict();

export const signUp = credentials.extend({
  name: z.string().trim().min(1).max(100).refine((name) => !name.includes("\0")).optional(),
  password: z.string().min(12).max(128),
  role: z.enum(["player", "coach"]),
  dateOfBirth: z.iso.date(),
}).strict();

export function signupIsMinor(dateOfBirth: string, role: "player" | "coach", now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  if (dateOfBirth > today) throw new ApiError("VALIDATION_ERROR");
  const age = Number(today.slice(0, 4)) - Number(dateOfBirth.slice(0, 4))
    - (today.slice(5) < dateOfBirth.slice(5) ? 1 : 0);
  if (age < 13) throw new ApiError("AGE_INELIGIBLE");
  if (age < 18 && role === "coach") throw new ApiError("ROLE_INELIGIBLE");
  return age < 18;
}

const errors = {
  VALIDATION_ERROR: [400, "Invalid request"],
  EMAIL_IN_USE: [409, "Email already exists"],
  INVALID_CREDENTIALS: [401, "Invalid email or password"],
  UNAUTHENTICATED: [401, "Valid session required"],
  FORBIDDEN: [403, "Access denied"],
  CSRF_INVALID: [403, "Invalid CSRF token or browser origin"],
  AGE_INELIGIBLE: [403, "Account does not satisfy the age requirement"],
  MINOR_COACH_PUBLICATION_FORBIDDEN: [403, "Minor coaches cannot publish a profile"],
  MINOR_COACH_CLASS_RESTRICTED: [403, "Coach classes require an adult coach"],
  MINOR_COACH_PAYOUT_RESTRICTED: [403, "Coach payouts require an adult coach"],
  MINOR_COMPETITION_RESTRICTED: [403, "Adult competition is not available to minors"],
  LEAGUE_NOT_FOUND: [404, "League not found"],
  DIVISION_NOT_FOUND: [404, "Division not found"],
  LEAGUE_ENROLLMENT_NOT_FOUND: [404, "Enrollment not found"],
  LEAGUE_ENROLLMENT_CONFLICT: [409, "An enrollment already exists"],
  LEAGUE_ENROLLMENT_UNAVAILABLE: [409, "League enrollment is unavailable"],
  MATCH_NOT_FOUND: [404, "Match not found"],
  MATCH_STATE_CONFLICT: [409, "Match state does not allow this action"],
  GAUNTLET_RUN_NOT_FOUND: [404, "Gauntlet run not found"],
  GAUNTLET_RUN_ACTIVE: [409, "An active Gauntlet run already exists"],
  GAUNTLET_RUN_STATE_CONFLICT: [409, "Gauntlet run state does not allow this action"],
  SAFETY_TARGET_NOT_FOUND: [404, "Safety target not found"],
  BLOCK_NOT_FOUND: [404, "Block not found"],
  ROLE_INELIGIBLE: [403, "Coaches must be at least 18"],
  GOOGLE_OAUTH_NOT_CONFIGURED: [503, "Google sign-in is not configured"],
  GOOGLE_OAUTH_UNAVAILABLE: [503, "Google sign-in is temporarily unavailable"],
  OAUTH_STATE_INVALID: [400, "Invalid or expired Google sign-in state"],
  OAUTH_CODE_EXCHANGE_FAILED: [400, "Google authorization code exchange failed"],
  GOOGLE_TOKEN_INVALID: [400, "Invalid Google credentials"],
  GOOGLE_EMAIL_UNVERIFIED: [400, "Google email must be verified"],
  ACCOUNT_LINK_REQUIRED: [409, "Google sign-in cannot automatically link this account"],
  GOOGLE_ALREADY_LINKED: [409, "This Google account is already linked to another account"],
  PENDING_TOKEN_INVALID: [400, "Invalid or expired Google registration token"],
  RATE_LIMITED: [429, "Too many attempts"],
  SESSION_NOT_FOUND: [404, "Activity session not found"],
  SESSION_CONFLICT: [409, "Activity overlaps an existing session or already uses its booking"],
  POST_NOT_FOUND: [404, "Post not found"],
  LEADERBOARD_SCOPE_NOT_FOUND: [404, "Leaderboard scope not found"],
  CHALLENGE_NOT_FOUND: [404, "Challenge not found"],
  CHALLENGE_ENROLLMENT_CLOSED: [409, "Challenge enrollment is closed"],
  MINOR_SOCIAL_RESTRICTED: [403, "Community interactions require an adult player"],
  MINOR_LEADERBOARD_RESTRICTED: [403, "Leaderboard participation requires an adult player"],
  MINOR_AI_COACH_RESTRICTED: [403, "AI Coach requires an adult player"],
  CONSENT_REQUIRED: [403, "Current consent for this purpose is required"],
  COURT_PROXIMITY_REQUIRED: [403, "You must be within 2 km of the court to check in"],
  PUBLIC_COURT_CITY_NOT_FOUND: [404, "Public court city not found"],
  PUBLIC_COURT_NOT_FOUND: [404, "Public court not found"],
  PUBLIC_COURT_RUN_NOT_FOUND: [404, "Public court run not found"],
  PUBLIC_COURT_RUN_CLOSED: [409, "This public court run is closed to joins"],
  CONSENT_VERSION_MISMATCH: [409, "Consent notice version is not current"],
  CLIP_UPLOAD_NOT_FOUND: [404, "Clip upload not found"],
  CLIP_UPLOAD_INCOMPLETE: [409, "Clip upload is incomplete"],
  CLIP_UPLOAD_EXPIRED: [409, "Clip upload has expired"],
  CLIP_UPLOAD_CONSUMED: [409, "Clip upload already has a job"],
  CLIP_UPLOAD_UNAVAILABLE: [503, "Clip upload unavailable"],
  CLIP_INVALID: [422, "Clip does not meet analysis limits"],
  AI_COACH_JOB_NOT_FOUND: [404, "AI Coach job not found"],
  AI_COACH_FEEDBACK_UNAVAILABLE: [409, "AI Coach feedback unavailable"],
  AI_COACH_QUOTA_EXHAUSTED: [429, "Monthly AI Coach analysis quota exhausted"],
  AI_COACH_USER_SPEND_CAP: [429, "AI Coach player spend cap reached"],
  AI_COACH_CAPACITY_UNAVAILABLE: [503, "AI Coach capacity unavailable"],
  SERVICE_UNAVAILABLE: [503, "Service unavailable"],
  NOT_FOUND: [404, "Endpoint not found"],
  PROFILE_NOT_FOUND: [404, "Profile not found"],
  COACH_NOT_FOUND: [404, "Coach not found"],
  PROFILE_ALREADY_INITIALIZED: [409, "Player profile is already initialized"],
  CLUB_NOT_FOUND: [404, "Club not found"],
  EXTERNAL_BOOKING_REQUIRED: [409, "Book directly with the club"],
  CLASS_CODE_NOT_FOUND: [404, "Class code not found"],
  MINOR_BOOKING_RESTRICTED: [403, "This booking is not available to minors"],
  ENTITLEMENT_REQUIRED: [403, "This action requires an entitlement"],
  IDEMPOTENCY_CONFLICT: [409, "Key was already used for a different request"],
  IDEMPOTENCY_IN_PROGRESS: [409, "Request is still being processed"],
  BOOKABLE_ITEM_NOT_FOUND: [404, "Bookable item not found"],
  BOOKING_UNAVAILABLE: [409, "Booking is no longer available"],
  BOOKING_CONFLICT: [409, "Booking conflicts with an existing reservation"],
  BOOKING_NOT_FOUND: [404, "Booking not found"],
  CANCELLATION_NOT_ALLOWED: [409, "Cancellation is not allowed"],
  BOOKING_PROVIDER_UNAVAILABLE: [503, "Booking provider is unavailable"],
  INVALID_WEBHOOK_SIGNATURE: [400, "Invalid Stripe webhook signature"],
  WEBHOOK_UNAVAILABLE: [503, "Webhook could not be accepted"],
  INTERNAL_ERROR: [500, "Internal server error"],
} as const;

export class ApiError extends Error {
  readonly status: number;

  constructor(readonly code: keyof typeof errors) {
    const [status, message] = errors[code];
    super(message);
    this.status = status;
  }
}
