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
const runs = `SELECT d.session_id AS id, d.park_id AS "courtId", d.format, d.max_players AS "maxPlayers",
  coalesce(s.starts_at, d.starts_at) AS "startsAt", coalesce(s.ends_at, d.ends_at) AS "endsAt",
  d.status, d.is_closed, coalesce(s.participant_count, d.max_players - d.spots_remaining) AS "joinedCount",
  d.waitlist_count AS "waitlistCount", coalesce(cp.status, 'not_joined') AS "myStatus",
  cp.waitlist_position AS "waitlistPosition", d.preferred_playstyle, d.min_elo, d.max_elo, d.min_utr, d.max_utr
  FROM app.public_court_runs_discovery d
  LEFT JOIN app.public_court_sessions s ON s.id = d.session_id
  LEFT JOIN app.public_court_participants cp ON cp.session_id = d.session_id AND cp.player_id = app.current_user_id()
  WHERE d.park_id = $1`;
const preferencesColumns = `opted_in AS "optedIn", interested_court_ids AS "interestedCourtIds",
  share_playstyle AS "sharePlaystyle", share_rating AS "shareRating", preferred_formats AS "preferredFormats"`;

type CourtRow = Omit<PublicCourt, "liveStatus" | "verifiedAt"> & { verifiedAt: Date };
type LiveRow = Omit<PublicCourtLiveStatus, "lastCheckInAt"> & { park_id: string; lastCheckInAt: Date };
type RunRow = Omit<PublicCourtRun, "startsAt" | "endsAt" | "matchmakingCriteria" | "waitlistPosition"> & {
  startsAt: Date; endsAt: Date; waitlistPosition: string | null;
  is_closed: boolean;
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
  const { rows: [row] } = await client.query<RunRow>(`${runs} AND d.session_id = $2`, [courtId, runId]);
  return row;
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

  private async liveStatuses(ids: string[], client: Pool | PoolClient) {
    const result = new Map<string, PublicCourtLiveStatus>();
    if (ids.length) {
      const { rows } = await client.query<LiveRow>(
        `${statuses} WHERE park_id = ANY($1::uuid[])`, [ids]);
      for (const { park_id, lastCheckInAt, ...status } of rows) {
        result.set(park_id, { ...status, lastCheckInAt: lastCheckInAt.toISOString() });
      }
    }
    return result;
  }

  private async withStatus(rows: CourtRow[]): Promise<PublicCourt[]> {
    const live = await this.liveStatuses(rows.map(({ id }) => id), this.servicePool);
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

  createCheckIn(courtId: string, actorId: string, observation: PublicCourtObservation) {
    const { openCourts, waitMinutes, surfaceCondition, courtIssues, crowdedness, note } = observation;
    return phaseAsUser(this.appPool, actorId, async (client) => {
      const { rows: [row] } = await client.query<{ id: string; courtId: string; createdAt: Date }>(
        `INSERT INTO app.public_court_checkins
          (park_id, player_id, open_courts_estimate, wait_minutes, surface_condition, court_issues, crowdedness, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, park_id AS "courtId", checked_in_at AS "createdAt"`,
        [courtId, actorId, openCourts, waitMinutes, surfaceCondition, courtIssues, crowdedness, note],
      );
      const checkIn = { ...observation, ...row, createdAt: row.createdAt.toISOString() };
      return { checkIn, liveStatus: (await this.liveStatuses([courtId], client)).get(courtId) ?? null };
    });
  }

  listRuns(courtId: string, actorId: string) {
    return phaseAsUser(this.appPool, actorId, async (client) => {
      const { rows } = await client.query<RunRow>(`${runs} AND NOT d.is_closed`, [courtId]);
      return rows.map(runFromRow);
    });
  }

  getRun(courtId: string, runId: string, actorId: string) {
    return phaseAsUser(this.appPool, actorId, async (client) => {
      const row = await runById(client, courtId, runId);
      return row && { run: runFromRow(row), isClosed: row.is_closed };
    });
  }

  async createRun(courtId: string, actorId: string, input: PublicCourtRunInput) {
    const { format, startsAt, endsAt, maxPlayers, matchmakingCriteria: criteria } = input;
    try {
      return await phaseAsUser(this.appPool, actorId, async (client) => {
        const { rows: [{ id }] } = await client.query<{ id: string }>(
          `INSERT INTO app.public_court_sessions (park_id, host_id, format, starts_at, ends_at, max_players,
            preferred_playstyle, min_elo, max_elo, min_utr, max_utr)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
          [courtId, actorId, format, startsAt, endsAt, maxPlayers, criteria?.playstyle,
            criteria?.eloRange?.min, criteria?.eloRange?.max, criteria?.utrRange?.min, criteria?.utrRange?.max],
        );
        return runFromRow(requiredRun(await runById(client, courtId, id)));
      });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "23514"
        && "constraint" in error && error.constraint === "public_court_sessions_check") throw new ApiError("VALIDATION_ERROR");
      throw error;
    }
  }

  async joinRun(courtId: string, runId: string, actorId: string) {
    try {
      return await phaseAsUser(this.appPool, actorId, async (client) => {
        const run = requiredRun(await runById(client, courtId, runId));
        if (run.is_closed) throw new ApiError("PUBLIC_COURT_RUN_CLOSED");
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

  async leaveRun(courtId: string, runId: string, actorId: string) {
    const removeMembership = (client: PoolClient) => client.query(`DELETE FROM app.public_court_participants
      WHERE session_id = $1 AND player_id = app.current_user_id()`, [runId]);
    const visible = await phaseAsUser(this.appPool, actorId, async (client) => {
      if (await runById(client, courtId, runId)) {
        await removeMembership(client);
        return true;
      }
      const membership = await client.query(`SELECT 1 FROM app.public_court_participants
        WHERE session_id = $1 AND player_id = app.current_user_id()`, [runId]);
      if (!membership.rowCount) throw new ApiError("PUBLIC_COURT_RUN_NOT_FOUND");
      return false;
    });
    if (!visible) {
      // A blocked run is hidden by RLS, but its members may still leave it.
      const venue = await serviceConnection(this.servicePool).query(`SELECT 1 FROM app.public_court_sessions
        WHERE id = $1 AND park_id = $2`, [runId, courtId]);
      if (!venue.rowCount) throw new ApiError("PUBLIC_COURT_RUN_NOT_FOUND");
      await phaseAsUser(this.appPool, actorId, removeMembership);
    }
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

const UTR_RANGE_HUNDREDTHS = 1550;
const ELO_RANGE = 4000;

function utrHundredths(utr: number | string | null) {
  return utr === null ? null : Math.round(Number(utr) * 100);
}

function ratingGap(requester: number | null, candidate: number | null, range: number) {
  if (requester === null || candidate === null || !Number.isFinite(requester) || !Number.isFinite(candidate)) return Number.MAX_VALUE;
  return Math.abs(requester - candidate) / range;
}

export function postgresPublicCourtCompetition(appPool: Pool, secret: string): PublicCourtCompetition {
  const paginate = paginator(secret);
  return {
    findPartners: ({ actorId, courtId, runId, ...page }) => phaseAsUser(appPool, actorId, async (client) => {
      const { matchmakingCriteria: criteria } = runId
        ? runFromRow(requiredRun(await runById(client, courtId, runId))) : {};
      const { rows: [requester] } = await client.query<{
        playstyle: CandidateRow["playstyle"]; utr: number | null; elo: number | null;
      }>(
        `SELECT COALESCE(o.playstyle, (
           SELECT a.playstyle FROM app.clip_analyses a JOIN app.ai_coach_jobs j ON j.id = a.job_id
           WHERE a.user_id = actor.id AND a.playstyle IS NOT NULL
             AND j.kind = 'clip_analysis' AND j.status = 'succeeded'
           ORDER BY a.created_at DESC, a.id DESC LIMIT 1
         )) AS playstyle, pp.self_reported_utr::float8 AS utr, pp.courtside_rating::float8 AS elo
         FROM (SELECT app.current_user_id() AS id) actor
         LEFT JOIN app.player_profiles pp ON pp.user_id = actor.id
         LEFT JOIN app.public_court_matchmaking_opt_ins o ON o.player_id = actor.id`,
      );
      const requestedPlaystyle = criteria?.playstyle ?? requester.playstyle;
      const requesterUtr = utrHundredths(requester.utr);
      const { rows } = await client.query<CandidateRow>(
        `SELECT player_id AS "playerId", display_name AS "displayName", playstyle,
          courtside_rating AS "courtsideRating", self_reported_utr AS "selfReportedUtr"
         FROM app.public_court_matchmaking WHERE park_id = $1
           AND char_length(display_name) BETWEEN 1 AND 120
           AND ($2::float8 IS NULL OR courtside_rating BETWEEN $2 AND $3)
           AND ($4::numeric IS NULL OR self_reported_utr BETWEEN $4 AND $5)`,
        [courtId, criteria?.eloRange?.min, criteria?.eloRange?.max,
          criteria?.utrRange?.min, criteria?.utrRange?.max],
      );
      const ranked = rows.map((candidate) => ({
        candidate,
        playstyleTier: requestedPlaystyle === null || candidate.playstyle === requestedPlaystyle ? 0 : candidate.playstyle === null ? 2 : 1,
        // Compare like-for-like first, then express each gap as a fraction of its own rating scale.
        distance: Math.min(ratingGap(requesterUtr, utrHundredths(candidate.selfReportedUtr), UTR_RANGE_HUNDREDTHS),
          ratingGap(requester.elo, candidate.courtsideRating, ELO_RANGE)),
      }));
      const result = paginate(ranked, ({ playstyleTier, distance, candidate }) => [playstyleTier, distance, candidate.playerId],
        (a, b) => a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2]),
        ["park-partners-by-fit-v3", actorId, courtId, runId, criteria, requestedPlaystyle, requesterUtr, requester.elo], page);
      return { items: result.items.map(({ candidate: { courtsideRating, selfReportedUtr, ...candidate } }) => ({
        ...candidate, ...(courtsideRating !== null && { courtsideRating }),
        ...(selfReportedUtr !== null && { selfReportedUtr: Number(selfReportedUtr) }),
      })), nextCursor: result.nextCursor };
    }),
  };
}
