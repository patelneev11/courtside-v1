import { z } from "zod";
import { challengeMetrics } from "../scoring.js";
import { pageQuery, uuid } from "./activity.js";

const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => !value.includes("\0"));
const cadence = z.enum(["weekly", "monthly"]);
const metric = z.enum(challengeMetrics);
const location = { clubId: uuid.transform((id) => id.toLowerCase()).optional(), city: text(120).optional(), state: text(120).optional() };
const timestamp = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString());
type Location = { clubId?: string; city?: string; state?: string };
const cityPair = ({ city, state }: Location) => (city === undefined) === (state === undefined);

export const challengeInput = z.strictObject({
  title: text(120), metric, cadence,
  target: z.number().min(0.01).max(99_999_999.99).refine((value) => Number(value.toFixed(2)) === value),
  startsAt: timestamp, endsAt: timestamp,
  description: text(2000).optional(), badgeLabel: text(120).optional(),
  ...location, isPublished: z.boolean().default(true),
}).refine((input) => cityPair(input) && (!input.clubId || !input.city) && Date.parse(input.endsAt) > Date.parse(input.startsAt));
export const challengeQuery = pageQuery.extend({
  ...location, cadence: cadence.optional(), metric: metric.optional(),
  status: z.enum(["active", "upcoming", "ended", "all"]).default("all"),
  joined: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
}).refine(cityPair);

export type ChallengeInput = z.output<typeof challengeInput>;
export type ChallengeFilters = Omit<z.output<typeof challengeQuery>, "limit" | "cursor">;
