import type { Pool, PoolClient } from "pg";
import { paginator } from "../phase-http.js";
import { ApiError } from "../schemas/auth.js";
import type {
  PublicCourtFilters, PublicCourtMatchmakingPreferences, PublicCourtObservation, PublicCourtRunInput,
} from "../schemas/public-courts.js";
import { phaseAsUser } from "./postgres-phase-transaction.js";
import type {
  PublicCourt, PublicCourtCity, PublicCourtCompetition, PublicCourtHittingPartner, PublicCourtLiveStatus,
  PublicCourtRun, PublicCourtStore,
} from "./public-court-store.js";
import { serviceConnection } from "./service-transaction.js";

const cities = `SELECT slug AS "citySlug", name AS city, state, timezone, rollout_status AS "cityStatus"
  FROM app.public_court_cities`;
const courts = `SELECT p.id, p.name AS "parkName", c.name AS city, c.slug AS "citySlug",
  c.rollout_status AS "cityStatus", c.timezone, p.neighborhood, p.latitude AS lat, p.longitude AS lng,
  p.court_count AS "courtCount", p.surface, p.venue_type AS "venueType", p.has_lights AS lit,
  to_char(p.lights_off_local_time, 'HH24:MI') AS "lightsOffLocalTime",
  p.access, p.amenities, p.max_group_run_players AS "maxGroupRunPlayers",
  p.source_url AS "sourceUrl", p.verified_at AS "verifiedAt"
  FROM app.public_parks p JOIN app.public_court_cities c ON c.slug = p.city_slug`;
const statuses = `SELECT park_id, open_courts AS "openCourts", wait_minutes AS "waitMinutes",
  surface_condition AS "surfaceCondition", court_issues AS "courtIssues", crowdedness,
  check_in_count_last_60m::integer AS "checkInCountLast60m", last_check_in_at AS "lastCheckInAt", is_stale AS "isStale"
  FROM app.public_park_live_status`;
const runs = `SELECT s.id, s.park_id AS "courtId", s.host_id, s.format, s.max_players AS "maxPlayers",
  s.starts_at AS "startsAt", s.ends_at AS "endsAt", s.status, s.participant_count AS "joinedCount",
  s.waitlist_count AS "waitlistCount", coalesce(cp.status, 'not_joined') AS "myStatus",
  cp.waitlist_position AS "waitlistPosition", s.preferred_playstyle, s.min_elo, s.max_elo, s.min_utr, s.max_utr
  FROM app.public_court_sessions s JOIN app.public_parks p ON p.id = s.park_id
  LEFT JOIN app.public_court_participants cp ON cp.session_id = s.id AND cp.player_id = app.current_user_id()
  WHERE s.park_id = $1`;
const preferencesColumns = `opted_in AS "optedIn", interested_court_ids AS "interestedCourtIds",
  share_playstyle AS "sharePlaystyle", share_rating AS "shareRating", preferred_formats AS "preferredFormats"`;

type CourtRow = Omit<PublicCourt, "liveStatus" | "verifiedAt"> & { verifiedAt: Date };
type LiveRow = Omit<PublicCourtLiveStatus, "lastCheckInAt"> & { park_id: string; lastCheckInAt: Date };
type RunRow = Omit<PublicCourtRun, "startsAt" | "endsAt" | "matchmakingCriteria" | "waitlistPosition"> & {
  startsAt: Date; endsAt: Date; waitlistPosition: string | null;
  host_id: string;
  preferred_playstyle: NonNullable<PublicCourtRunInput["matchmakingCriteria"]>["playstyle"] | null;
  min_elo: number | null; max_elo: number | null; min_utr: string | null; max_utr: string | null;
};
type CandidateRow = Omit<PublicCourtHittingPartner, "courtsideRating" | "selfReportedUtr"> & {
  courtsideRating: number | null; selfReportedUtr: string | null;
};

function runFromRow(row: RunRow): PublicCourtRun {
  const { id, courtId, status, format, maxPlayers, joinedCount, waitlistCount, startsAt, endsAt, waitlistPosition, myStatus,
    preferred_playstyle, min_elo, max_elo, min_utr, max_utr } = row;
  const criteria = {
    ...(preferred_playstyle && { playstyle: preferred_playstyle }),
    ...(min_elo !== null && max_elo !== null && { eloRange: { min: min_elo, max: max_elo } }),
    ...(min_utr !== null && max_utr !== null && { utrRange: { min: Number(min_utr), max: Number(max_utr) } }),
  };
  return {
    id, courtId, status, format, maxPlayers, joinedCount, waitlistCount,
    startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(),
    ...(Object.keys(criteria).length && { matchmakingCriteria: criteria }),
    ...(myStatus === "waitlisted" ? { myStatus, waitlistPosition: Number(waitlistPosition) } : { myStatus }),
  };
}

async function runById(client: PoolClient, courtId: string, runId: string) {
  const { rows: [row] } = await client.query<RunRow>(`${runs} AND s.id = $2`, [courtId, runId]);
  return row;
}

async function visibleRuns(rows: RunRow[], actorId: string, servicePool: Pool) {
  const owned = rows.filter((row) => row.host_id === actorId);
  if (!owned.length) return rows;
  // Session RLS lets hosts manage their own runs even when a participant blocks them.
  const { rows: hidden } = await serviceConnection(servicePool).query<{ session_id: string }>(
    `SELECT DISTINCT cp.session_id FROM app.public_court_participants cp
     WHERE cp.session_id = ANY($1::uuid[]) AND cp.status = 'joined' AND cp.player_id <> $2
       AND EXISTS (SELECT FROM app.blocks b
         WHERE (b.blocker_id = $2 AND b.blocked_id = cp.player_id)
            OR (b.blocker_id = cp.player_id AND b.blocked_id = $2))`,
    [owned.map(({ id }) => id), actorId]);
  const hiddenIds = new Set(hidden.map(({ session_id }) => session_id));
  return rows.filter(({ id }) => !hiddenIds.has(id));
}

async function visibleRun(client: PoolClient, courtId: string, runId: string, actorId: string, servicePool: Pool) {
  const row = await runById(client, courtId, runId);
  return row && (await visibleRuns([row], actorId, servicePool))[0];
}

function requiredRun<T>(run: T | undefined): T {
  if (!run) throw new ApiError("PUBLIC_COURT_RUN_NOT_FOUND");
  return run;
}

function sqlState(error: unknown) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

function withoutEmptyFormats({ preferredFormats, ...rest }: PublicCourtMatchmakingPreferences) {
  return { ...rest, ...(preferredFormats?.length && { preferredFormats }) };
}

export class PostgresPublicCourtStore implements PublicCourtStore {
  constructor(private readonly appPool: Pool, private readonly servicePool: Pool) {}

  async listCities() {
    return (await this.appPool.query<PublicCourtCity>(cities)).rows;
  }

  async getCity(slug: string) {
    return (await this.appPool.query<PublicCourtCity>(`${cities} WHERE slug = $1`, [slug])).rows[0];
  }

  private async liveStatuses(ids: string[]) {
    const result = new Map<string, PublicCourtLiveStatus>();
    if (ids.length) {
      const { rows } = await serviceConnection(this.servicePool).query<LiveRow>(
        `${statuses} WHERE park_id = ANY($1::uuid[])`, [ids]);
      for (const { park_id, lastCheckInAt, ...status } of rows) {
        result.set(park_id, { ...status, lastCheckInAt: lastCheckInAt.toISOString() });
      }
    }
    return result;
  }

  private async withStatus(rows: CourtRow[]): Promise<PublicCourt[]> {
    const live = await this.liveStatuses(rows.map(({ id }) => id));
    return rows.map(({ verifiedAt, ...court }) =>
      ({ ...court, verifiedAt: verifiedAt.toISOString(), liveStatus: live.get(court.id) ?? null }));
  }

  async listCourts({ citySlug, neighborhood, surface, venueType, lit, hasOpenCourts, lat, lng, radiusKm }: PublicCourtFilters) {
    const { rows } = await this.appPool.query<CourtRow>(`${courts}
      WHERE p.city_slug = $1
        AND ($2::text IS NULL OR lower(p.neighborhood) = lower($2))
        AND ($3::text IS NULL OR p.surface = $3)
        AND ($4::text IS NULL OR p.venue_type = $4)
        AND ($5::boolean IS NULL OR p.has_lights = $5)
        AND ($8::float8 IS NULL OR 12742 * asin(sqrt(least(1,
          sin(radians(p.latitude - $6::float8) / 2)^2
          + cos(radians(p.latitude)) * cos(radians($6::float8))
          * sin(radians(p.longitude - $7::float8) / 2)^2))) <= $8)`,
    [citySlug, neighborhood, surface, venueType, lit, lat, lng, radiusKm]);
    const results = await this.withStatus(rows);
    return hasOpenCourts === undefined ? results : results.filter(({ liveStatus }) =>
      liveStatus && !liveStatus.isStale && (liveStatus.openCourts > 0) === hasOpenCourts);
  }

  async getCourt(courtId: string) {
    const { rows } = await this.appPool.query<CourtRow>(`${courts} WHERE p.id = $1`, [courtId]);
    return (await this.withStatus(rows))[0];
  }

  async createCheckIn(courtId: string, actorId: string, observation: PublicCourtObservation) {
    const { openCourts, waitMinutes, surfaceCondition, courtIssues, crowdedness, note } = observation;
    const checkIn = await phaseAsUser(this.appPool, actorId, async (client) => {
      const { rows: [row] } = await client.query<{ id: string; courtId: string; createdAt: Date }>(
        `INSERT INTO app.public_court_checkins
          (park_id, player_id, open_courts_estimate, wait_minutes, surface_condition, court_issues, crowdedness, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, park_id AS "courtId", checked_in_at AS "createdAt"`,
        [courtId, actorId, openCourts, waitMinutes, surfaceCondition, courtIssues, crowdedness, note],
      );
      return { ...observation, ...row, createdAt: row.createdAt.toISOString() };
    });
    return { checkIn, liveStatus: (await this.liveStatuses([checkIn.courtId])).get(checkIn.courtId) ?? null };
  }

  listRuns(courtId: string, actorId: string, now: number) {
    return phaseAsUser(this.appPool, actorId, async (client) => {
      const { rows } = await client.query<RunRow>(`${runs} AND s.ends_at > $2 AND s.status IN ('open', 'full')`,
        [courtId, new Date(now)]);
      return (await visibleRuns(rows, actorId, this.servicePool)).map(runFromRow);
    });
  }

  getRun(courtId: string, runId: string, actorId: string) {
    return phaseAsUser(this.appPool, actorId, async (client) => {
      const row = await visibleRun(client, courtId, runId, actorId, this.servicePool);
      return row && runFromRow(row);
    });
  }

  createRun(courtId: string, actorId: string, input: PublicCourtRunInput) {
    return phaseAsUser(this.appPool, actorId, async (client) => {
      const { format, startsAt, endsAt, maxPlayers, matchmakingCriteria: criteria } = input;
      const { rows: [{ id }] } = await client.query<{ id: string }>(
        `INSERT INTO app.public_court_sessions (park_id, host_id, format, starts_at, ends_at, max_players,
          preferred_playstyle, min_elo, max_elo, min_utr, max_utr)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [courtId, actorId, format, startsAt, endsAt, maxPlayers, criteria?.playstyle,
          criteria?.eloRange?.min, criteria?.eloRange?.max, criteria?.utrRange?.min, criteria?.utrRange?.max],
      );
      return runFromRow(requiredRun(await runById(client, courtId, id)));
    });
  }

  async joinRun(courtId: string, runId: string, actorId: string) {
    try {
      return await phaseAsUser(this.appPool, actorId, async (client) => {
        requiredRun(await visibleRun(client, courtId, runId, actorId, this.servicePool));
        await client.query(`INSERT INTO app.public_court_participants (session_id, player_id) VALUES ($1, $2)
          ON CONFLICT (session_id, player_id) DO NOTHING`, [runId, actorId]);
        return runFromRow(requiredRun(await runById(client, courtId, runId)));
      });
    } catch (error) {
      if (sqlState(error) === "42501" || sqlState(error) === "23503") throw new ApiError("PUBLIC_COURT_RUN_NOT_FOUND");
      if (sqlState(error) === "23514") throw new ApiError("PUBLIC_COURT_RUN_CLOSED");
      throw error;
    }
  }

  leaveRun(courtId: string, runId: string, actorId: string) {
    return phaseAsUser(this.appPool, actorId, async (client) => {
      if (!(await runById(client, courtId, runId))) {
        const membership = await client.query(`SELECT 1 FROM app.public_court_participants
          WHERE session_id = $1 AND player_id = app.current_user_id()`, [runId]);
        if (!membership.rowCount) throw new ApiError("PUBLIC_COURT_RUN_NOT_FOUND");
        // A blocked run is hidden by RLS, but its members may still leave it.
        const venue = await serviceConnection(this.servicePool).query(`SELECT 1 FROM app.public_court_sessions
          WHERE id = $1 AND park_id = $2`, [runId, courtId]);
        if (!venue.rowCount) throw new ApiError("PUBLIC_COURT_RUN_NOT_FOUND");
      }
      await client.query(`DELETE FROM app.public_court_participants
        WHERE session_id = $1 AND player_id = app.current_user_id()`, [runId]);
    });
  }

  getMatchmakingPreferences(actorId: string) {
    return phaseAsUser(this.appPool, actorId, async (client) => {
      const { rows: [row] } = await client.query<PublicCourtMatchmakingPreferences>(
        `SELECT ${preferencesColumns} FROM app.public_court_matchmaking_opt_ins WHERE player_id = $1`, [actorId]);
      return withoutEmptyFormats(row ?? { optedIn: false, interestedCourtIds: [], sharePlaystyle: false, shareRating: "none" });
    });
  }

  async setMatchmakingPreferences(actorId: string, preferences: PublicCourtMatchmakingPreferences) {
    const { interestedCourtIds, optedIn, sharePlaystyle, shareRating, preferredFormats = [] } = preferences;
    try {
      return await phaseAsUser(this.appPool, actorId, async (client) => {
        const { rows: [row] } = await client.query<PublicCourtMatchmakingPreferences>(
          `INSERT INTO app.public_court_matchmaking_opt_ins
            (player_id, opted_in, interested_court_ids, share_playstyle, share_rating, preferred_formats)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (player_id) DO UPDATE SET opted_in = excluded.opted_in,
            interested_court_ids = excluded.interested_court_ids, share_playstyle = excluded.share_playstyle,
            share_rating = excluded.share_rating, preferred_formats = excluded.preferred_formats
           RETURNING ${preferencesColumns}`,
          [actorId, optedIn, interestedCourtIds, sharePlaystyle, shareRating, preferredFormats],
        );
        return withoutEmptyFormats(row);
      });
    } catch (error) {
      if (sqlState(error) === "42501") throw new ApiError("VALIDATION_ERROR");
      throw error;
    }
  }
}

export function postgresPublicCourtCompetition(appPool: Pool, servicePool: Pool, secret: string): PublicCourtCompetition {
  const paginate = paginator(secret);
  return {
    findPartners: ({ actorId, courtId, runId, ...page }) => phaseAsUser(appPool, actorId, async (client) => {
      const { matchmakingCriteria: criteria } = runId
        ? runFromRow(requiredRun(await visibleRun(client, courtId, runId, actorId, servicePool))) : {};
      const { rows } = await client.query<CandidateRow>(
        `SELECT player_id AS "playerId", display_name AS "displayName", playstyle,
          courtside_rating AS "courtsideRating", self_reported_utr AS "selfReportedUtr"
         FROM app.public_court_matchmaking WHERE park_id = $1
           AND char_length(display_name) BETWEEN 1 AND 120
           AND ($2::text IS NULL OR playstyle = $2)
           AND ($3::float8 IS NULL OR courtside_rating BETWEEN $3 AND $4)
           AND ($5::numeric IS NULL OR self_reported_utr BETWEEN $5 AND $6)`,
        [courtId, criteria?.playstyle, criteria?.eloRange?.min, criteria?.eloRange?.max,
          criteria?.utrRange?.min, criteria?.utrRange?.max],
      );
      const result = paginate(rows.map(({ courtsideRating, selfReportedUtr, ...candidate }, index) => ({
        index, candidate: {
          ...candidate, ...(courtsideRating !== null && { courtsideRating }),
          ...(selfReportedUtr !== null && { selfReportedUtr: Number(selfReportedUtr) }),
        },
      })), ({ index, candidate }) => [index, candidate.playerId], 1, ["park-partners", actorId, courtId, runId], page);
      return { items: result.items.map(({ candidate }) => candidate), nextCursor: result.nextCursor };
    }),
  };
}
