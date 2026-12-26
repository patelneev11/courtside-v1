import { z } from "zod";

const emailPattern = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i;
const email = z.string().trim().max(254).pipe(z.email({ pattern: emailPattern })).transform((value) => value.toLowerCase());

export const signIn = z.object({
  email,
  password: z.string().min(1).max(128),
});

export const signUp = signIn.extend({
  name: z.string().trim().min(1).max(100),
  password: z.string().min(12).max(128),
  role: z.enum(["player", "coach"]),
});

const errors = {
  VALIDATION_ERROR: [400, "Invalid request"],
  EMAIL_ALREADY_EXISTS: [409, "Email already exists"],
  INVALID_CREDENTIALS: [401, "Invalid email or password"],
  UNAUTHORIZED: [401, "Valid session required"],
  FORBIDDEN: [403, "Access denied"],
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
