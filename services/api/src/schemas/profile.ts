import { z } from "zod";
import type { ProvisionalSkillBand } from "../client/generated.js";
import { ApiError } from "./auth.js";

const nullableText = z.string().nullable().default(null);
const selfReportedNumber = (max: number, scale: number) => z.number().min(1).max(max)
  .refine((value) => Math.round(value * scale) / scale === value).nullable().default(null);

export const accountUpdate = z.strictObject({
  name: z.string().nullable().optional(),
  image: z.url({ protocol: /^https$/ }).refine((value) => value.startsWith("https://") && value === value.trim())
    .nullable().optional(),
});

export const playerProfileInput = z.strictObject({
  displayName: nullableText,
  selfReportedUtr: selfReportedNumber(16.5, 100),
  selfReportedNtrp: selfReportedNumber(7, 10),
  dominantHand: z.enum(["right", "left", "ambidextrous"]).nullable().default(null),
  backhandStyle: z.enum(["one_handed", "two_handed"]).nullable().default(null),
  preferredSurface: z.enum(["hard", "clay", "grass", "indoor", "any"]).nullable().default(null),
  homeCity: nullableText,
  homeState: nullableText,
  homeZip: nullableText,
  homeRadiusMiles: z.int().min(1).max(100).nullable().default(15),
  provisionalSkillBand: z.enum(["3.0", "3.5", "4.0", "4.5"]).optional(),
});

export const coachProfileInput = z.strictObject({
  displayName: nullableText,
  bio: nullableText,
  certifications: z.array(z.string()).default([]),
  playingBackground: nullableText,
  hourlyRateCents: z.int().min(0).max(2147483647).nullable().default(null),
  homeCity: nullableText,
  homeState: nullableText,
  isPublic: z.boolean().default(false),
});

export type PlayerProfileFields = z.infer<typeof playerProfileInput>;
export type CoachProfileFields = z.infer<typeof coachProfileInput>;

export function initialRating(band?: ProvisionalSkillBand) {
  return band === undefined ? 1500 : ({ "3.0": 1300, "3.5": 1400, "4.0": 1500, "4.5": 1600 })[band];
}

export const pageQuery = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(100)).default(20),
});
export const coachQuery = pageQuery.extend({ city: z.string().min(1).optional(), state: z.string().min(1).optional() });
export const timestamp = z.iso.datetime({ offset: true }).refine((value) => /T\d{2}:\d{2}:\d{2}/.test(value));
export const openingQuery = pageQuery.extend({ startsAt: timestamp, endsAt: timestamp })
  .refine(({ startsAt, endsAt }) => Date.parse(endsAt) > Date.parse(startsAt));
export const coachUserId = z.uuid().transform((value) => value.toLowerCase());

export function parseProfileInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError("VALIDATION_ERROR");
  return result.data;
}

export function pageOffset(cursor: string | undefined, scope: string) {
  if (!cursor) return 0;
  const match = /^([1-9]\d*)\.([\w-]+)$/.exec(cursor);
  const offset = Number(match?.[1]);
  if (!match || !Number.isSafeInteger(offset) || match[2] !== Buffer.from(scope).toString("base64url")) {
    throw new ApiError("VALIDATION_ERROR");
  }
  return offset;
}

export function pageResult<T>(rows: T[], limit: number, offset: number, scope: string) {
  return {
    items: rows.slice(0, limit),
    nextCursor: rows.length > limit ? `${offset + limit}.${Buffer.from(scope).toString("base64url")}` : null,
  };
}
