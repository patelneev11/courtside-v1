import { z } from "zod";
import { activityWindows, leaderboardMetrics } from "../scoring.js";

export const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const metric = z.number().int().nonnegative().nullish();
export const sessionInput = z.strictObject({
  startsAt: timestamp, endsAt: timestamp, distanceMeters: metric, caloriesBurned: metric, bookingId: uuid.optional(),
}).refine(({ startsAt, endsAt }) => Date.parse(endsAt) > Date.parse(startsAt));
export const postInput = z.strictObject({
  text: z.string().min(1).max(2000), visibility: z.enum(["private", "community"]).default("private"),
});
export const commentInput = z.strictObject({ text: z.string().min(1).max(1000) });
export const visibilityInput = z.strictObject({ visible: z.boolean() });
export const consentInput = z.strictObject({
  policyVersion: z.string().min(1).max(64), video: z.literal(true), health: z.literal(true),
});
export const pageQuery = z.strictObject({
  cursor: z.string().min(1).max(1024).optional(),
  limit: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().int().min(1).max(100)).default(20),
});
const scopeName = z.string().min(1);
export const leaderboardQuery = pageQuery.extend({
  city: scopeName.optional(), state: scopeName.optional(), clubId: uuid.optional(), courtName: scopeName.optional(),
  metric: z.enum(leaderboardMetrics).default("elo"), window: z.enum(activityWindows).default("all_time"),
}).refine(({ city, state, clubId, courtName }) =>
  clubId ? city === undefined && state === undefined : !!city && !!state && courtName === undefined,
);
