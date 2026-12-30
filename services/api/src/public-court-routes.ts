import type { PhaseReceipts } from "./db/activity-store.js";
import type { PublicCourtCompetition, PublicCourtStore } from "./db/public-court-store.js";
import { requireRole } from "./middleware/auth.js";
import { created, mutations, noContent, ok, paginator, parse, query, type Context } from "./phase-http.js";
import { checkInBudget, joinBudget, leaveBudget, preferenceWriteBudget, readBudget, runCreationBudget } from "./public-court-limits.js";
import { ApiError } from "./schemas/auth.js";
import { entityId } from "./schemas/book.js";
import { checkInInput, courtQuery, matchmakingPreferences, matchmakingQuery, publicCourtPageQuery, runInput } from "./schemas/public-courts.js";

const pathPattern = /^\/api\/v1\/public-courts(?:\/([^/]+)(?:\/(check-ins|matchmaking|runs)(?:\/([^/]+)\/join)?)?)?$/;
const CHECK_IN_RADIUS_KM = 2;
const EARTH_RADIUS_KM = 6371;
const radians = (degrees: number) => degrees * Math.PI / 180;

function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const haversine = Math.sin(radians(b.lat - a.lat) / 2) ** 2
    + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(radians(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(Math.min(1, haversine)));
}

export type PublicCourtOptions = { store: PublicCourtStore; receipts: PhaseReceipts; competition: PublicCourtCompetition };
type Authenticate = () => Promise<Context["actor"]>;

function requireAdultPlayer(actor: Context["actor"]) {
  requireRole(actor.roles, "player");
  if (actor.isMinor || actor.ageScreenedAt === null) throw new ApiError("AGE_INELIGIBLE");
}

export function publicCourtRoutes({ store, receipts, competition }: PublicCourtOptions, secret: string,
  clientIp: (request: Context["request"]) => string) {
  const paginate = paginator(secret);
  const limitCheckIn = checkInBudget();
  const limitJoin = joinBudget();
  const limitRunCreation = runCreationBudget();
  const limitPreferenceWrite = preferenceWriteBudget();
  const limitLeave = leaveBudget();
  const limitRead = readBudget();
  const mutate = mutations(receipts, (actorId) => limitJoin(actorId, Date.now()));

  function enforceLimit(response: Context["response"], retryAfter: number) {
    if (!retryAfter) return;
    response.setHeader("Retry-After", retryAfter);
    throw new ApiError("RATE_LIMITED");
  }

  async function facility(id: string, now: number) {
    const court = await store.getCourt(id, now);
    if (!court) throw new ApiError("PUBLIC_COURT_NOT_FOUND");
    return court;
  }

  return async (method: string | undefined, ctx: Omit<Context, "actor">, authenticate: Authenticate) => {
    if (ctx.url.pathname === "/api/v1/public-courts/me/matchmaking-preferences" && (method === "GET" || method === "PUT")) {
      const actor = await authenticate();
      requireAdultPlayer(actor);
      const now = Date.now();
      enforceLimit(ctx.response, method === "GET" ? limitRead(`preferences:${actor.id}`, now) : limitPreferenceWrite(actor.id, now));
      return ok(method === "GET" ? await store.getMatchmakingPreferences(actor.id)
        : await store.setMatchmakingPreferences(actor.id, parse(matchmakingPreferences, await ctx.readJson())));
    }
    const match = pathPattern.exec(ctx.url.pathname);
    if (!match) return;
    const [, rawCourtId, resource, rawRunId] = match;
    const now = Date.now();
    if (method === "GET" && !resource) {
      const route = rawCourtId === "cities" ? "cities" : rawCourtId ? "court" : "directory";
      enforceLimit(ctx.response, limitRead(`${route}:${clientIp(ctx.request)}`, now));
      if (rawCourtId === "cities") {
        const page = parse(publicCourtPageQuery, query(ctx.url));
        return ok(paginate(await store.listCities(), (city) => [0, city.citySlug], 1, ["public-court-cities"], page));
      }
      if (rawCourtId) return ok(await facility(parse(entityId, rawCourtId), now));
      const { city: citySlug, limit, cursor, ...filters } = parse(courtQuery, query(ctx.url));
      const city = await store.getCity(citySlug);
      if (!city) throw new ApiError("PUBLIC_COURT_CITY_NOT_FOUND");
      const rows = city.cityStatus === "active" ? await store.listCourts({ citySlug, ...filters }, now) : [];
      return ok(paginate(rows, (court) => [0, court.id], 1, ["public-courts", citySlug, filters], { limit, cursor }));
    }

    const joining = resource === "runs" && rawRunId !== undefined && method === "POST";
    const leaving = resource === "runs" && rawRunId !== undefined && method === "DELETE";
    const listingRuns = resource === "runs" && !rawRunId && method === "GET";
    const creatingRun = resource === "runs" && !rawRunId && method === "POST";
    const checkingIn = resource === "check-ins" && !rawRunId && method === "POST";
    const matchmaking = resource === "matchmaking" && !rawRunId && method === "GET";
    if (!joining && !leaving && !listingRuns && !creatingRun && !checkingIn && !matchmaking) return;

    const actor = await authenticate();
    const writeContext = { ...ctx, actor };
    const courtId = parse(entityId, rawCourtId).toLowerCase();
    if (leaving) {
      const runId = parse(entityId, rawRunId);
      enforceLimit(ctx.response, limitLeave(actor.id, now));
      await store.leaveRun(courtId, runId, actor.id);
      return noContent;
    }
    requireAdultPlayer(actor);

    if (joining) {
      const runId = parse(entityId, rawRunId);
      return mutate(writeContext, null, async () => ok(await store.joinRun(courtId, runId, actor.id)), {
        limited: true,
        authorize: async (replay) => {
          if (replay) {
            const snapshot = await store.getRun(courtId, runId, actor.id);
            if (!snapshot) throw new ApiError("PUBLIC_COURT_RUN_NOT_FOUND");
            if (snapshot.isClosed) throw new ApiError("PUBLIC_COURT_RUN_CLOSED");
            if (replay.body === undefined) throw new ApiError("IDEMPOTENCY_CONFLICT");
          }
        },
      });
    }

    if (listingRuns || matchmaking) enforceLimit(ctx.response, limitRead(`${resource}:${actor.id}`, now));
    const court = await facility(courtId, now);
    if (checkingIn) {
      const { proximity, proximityConsent, ...observation } = parse(checkInInput, await ctx.readJson());
      if (!proximityConsent) throw new ApiError("CONSENT_REQUIRED");
      if (distanceKm(proximity, court) > CHECK_IN_RADIUS_KM) throw new ApiError("COURT_PROXIMITY_REQUIRED");
      if (observation.openCourts > court.courtCount) throw new ApiError("VALIDATION_ERROR");
      return mutate(writeContext, observation,
        async () => created(await store.createCheckIn(courtId, actor.id, observation, now)),
        { limited: true, rateLimit: (actorId) => limitCheckIn(actorId, courtId, Date.now()) });
    }
    if (creatingRun) {
      const input = parse(runInput, await ctx.readJson());
      return mutate(writeContext, input, async () => {
        if (Date.parse(input.startsAt) <= now || (input.format === "group"
          && (court.maxGroupRunPlayers === null || input.maxPlayers > court.maxGroupRunPlayers))) {
          throw new ApiError("VALIDATION_ERROR");
        }
        return created(await store.createRun(courtId, actor.id, input));
      }, { limited: true, rateLimit: (actorId) => limitRunCreation(actorId, Date.now()) });
    }
    if (listingRuns) {
      const page = parse(publicCourtPageQuery, query(ctx.url));
      const runs = await store.listRuns(courtId, actor.id, now);
      return ok(paginate(runs, (run) => [Date.parse(run.startsAt), run.id], 1, ["public-court-runs", courtId, actor.id], page));
    }

    const { runId, cursor, limit } = parse(matchmakingQuery, query(ctx.url));
    if (runId && !(await store.getRun(courtId, runId, actor.id))) throw new ApiError("PUBLIC_COURT_RUN_NOT_FOUND");
    const page = await competition.findPartners({ courtId, actorId: actor.id, ...(runId && { runId }), ...(cursor && { cursor }), limit });
    return ok({
      items: page.items.map(({ playerId, displayName, playstyle, courtsideRating, selfReportedUtr }) =>
        ({ playerId, displayName, ...(playstyle !== null && { playstyle }), courtsideRating, selfReportedUtr })),
      nextCursor: page.nextCursor,
    });
  };
}
