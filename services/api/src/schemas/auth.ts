import { z } from "zod";

const emailPattern = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i;
const email = z.string().trim().max(254).pipe(z.email({ pattern: emailPattern })).transform((value) => value.toLowerCase());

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
  if (age < 13) throw new ApiError("PARENTAL_CONSENT_REQUIRED");
  if (age < 18 && role === "coach") throw new ApiError("COACH_AGE_REQUIREMENT");
  return age < 18;
}

const errors = {
  VALIDATION_ERROR: [400, "Invalid request"],
  EMAIL_IN_USE: [409, "Email already exists"],
  INVALID_CREDENTIALS: [401, "Invalid email or password"],
  UNAUTHENTICATED: [401, "Valid session required"],
  FORBIDDEN: [403, "Access denied"],
  CSRF_FAILED: [403, "Same-origin browser request required"],
  PARENTAL_CONSENT_REQUIRED: [403, "Verified parental consent is required for children under 13"],
  COACH_AGE_REQUIREMENT: [403, "Coaches must be at least 18"],
  RATE_LIMITED: [429, "Too many attempts"],
  SERVICE_UNAVAILABLE: [503, "Service unavailable"],
  NOT_FOUND: [404, "Endpoint not found"],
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
