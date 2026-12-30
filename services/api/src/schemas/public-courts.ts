import { z } from "zod";
import { entityId } from "./book.js";
import { pageQuery, timestamp } from "./profile.js";

const surface = z.enum(["hard", "clay", "grass", "synthetic", "mixed", "other"]);
const venueType = z.enum(["indoor", "outdoor", "mixed"]);
const condition = z.enum(["dry", "damp", "wet", "unplayable"]);
const issue = z.enum(["cracked", "nets_damaged", "nets_missing", "lights_out", "standing_water"]);
const crowdedness = z.enum(["empty", "light", "moderate", "busy", "full"]);
const playstyle = z.enum([
  "aggressive_baseliner", "defensive_baseliner", "counterpuncher", "all_court", "serve_and_volley", "big_server",
]);

const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const numeric = (schema: z.ZodNumber) => z.string()
  .regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i).transform(Number).pipe(schema);
const boolean = z.enum(["true", "false"]).transform((value) => value === "true");
const coarse = (value: number) => Math.round(value * 100) / 100 === value;
const MAX_RUN_DURATION_MS = 6 * 60 * 60 * 1000;

export const publicCourtPageQuery = z.strictObject(pageQuery.shape);
export const courtQuery = publicCourtPageQuery.extend({
  city: z.string().min(1).max(100).default("chicago").transform((value) => value === "Chicago" ? "chicago" : value),
  neighborhood: z.string().min(1).max(120).optional(),
  surface: surface.optional(),
  venueType: venueType.optional(),
  lit: boolean.optional(),
  hasOpenCourts: boolean.optional(),
  lat: numeric(latitude).refine(coarse).optional(),
  lng: numeric(longitude).refine(coarse).optional(),
  radiusKm: numeric(z.number().gt(0).max(50)).optional(),
}).refine(({ lat, lng, radiusKm }) =>
  (lat === undefined && lng === undefined && radiusKm === undefined)
  || (lat !== undefined && lng !== undefined && radiusKm !== undefined));
export const matchmakingQuery = publicCourtPageQuery.extend({ runId: entityId.optional() });

const observation = z.strictObject({
  openCourts: z.int().min(0).max(100),
  waitMinutes: z.int().min(0).max(240),
  surfaceCondition: condition,
  courtIssues: z.array(issue).refine((values) => new Set(values).size === values.length),
  crowdedness,
  note: z.string().min(1).max(160).optional(),
});
export const checkInInput = observation.extend({
  proximityConsent: z.boolean().optional(),
  proximity: z.strictObject({ lat: latitude.refine(coarse), lng: longitude.refine(coarse) }),
});

const ratingRange = (bound: z.ZodNumber) => z.strictObject({ min: bound, max: bound }).refine(({ min, max }) => min <= max);
const criteria = z.strictObject({
  playstyle: playstyle.optional(),
  eloRange: ratingRange(z.number().min(0).max(4000)).optional(),
  utrRange: ratingRange(z.number().min(1).max(16.5)).optional(),
});

export const runInput = z.strictObject({
  format: z.enum(["singles", "doubles", "group"]),
  maxPlayers: z.int().min(2).max(32),
  startsAt: timestamp,
  endsAt: timestamp,
  matchmakingCriteria: criteria.optional(),
}).refine(({ format, maxPlayers, startsAt, endsAt }) =>
  (format !== "singles" || maxPlayers === 2)
  && (format !== "doubles" || maxPlayers === 4)
  && Date.parse(endsAt) > Date.parse(startsAt)
  && Date.parse(endsAt) - Date.parse(startsAt) <= MAX_RUN_DURATION_MS);

export const matchmakingPreferences = z.strictObject({
  optedIn: z.boolean(),
  interestedCourtIds: z.array(entityId.transform((id) => id.toLowerCase())).max(25)
    .refine((ids) => new Set(ids).size === ids.length),
  sharePlaystyle: z.boolean(),
  shareRating: z.enum(["none", "courtside_elo", "self_reported_utr", "both"]),
  preferredFormats: z.array(z.enum(["singles", "doubles", "hitting"])).max(3)
    .refine((formats) => new Set(formats).size === formats.length).optional(),
});

export type PublicCourtSurface = z.output<typeof surface>;
export type PublicCourtVenueType = z.output<typeof venueType>;
export type PublicCourtPlaystyle = z.output<typeof playstyle>;
export type PublicCourtObservation = z.output<typeof observation>;
export type PublicCourtRunInput = z.output<typeof runInput>;
export type PublicCourtMatchmakingPreferences = z.output<typeof matchmakingPreferences>;
export type PublicCourtFilters = Omit<z.output<typeof courtQuery>, "cursor" | "limit" | "city"> & { citySlug: string };
