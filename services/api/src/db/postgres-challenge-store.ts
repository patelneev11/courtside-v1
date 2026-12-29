import type { Pool } from "pg";
import { ApiError } from "../schemas/auth.js";
import type { ChallengeFilters } from "../schemas/challenges.js";
import { legacyChallengeMetrics } from "../scoring.js";
import type { Challenge, ChallengeStore, ChallengeSummary } from "./challenge-store.js";
import { hasPointLedger } from "./leaderboard-point-ledger.js";
import { phaseAsUser } from "./postgres-phase-transaction.js";
import { serviceConnection } from "./service-transaction.js";

type Row = Omit<Challenge, "startsAt" | "endsAt" | "createdAt"> & { startsAt: Date; endsAt: Date; createdAt: Date };
type SummaryRow = Row & Pick<ChallengeSummary, "viewerJoined" | "participantCount">;
const columns = `id, title, metric, target::float8 AS target, cadence, club_id AS "clubId", city, state,
  starts_at AS "startsAt", ends_at AS "endsAt", is_published AS "isPublished", created_at AS "createdAt"`;
const toChallenge = <T extends Row>(row: T) => ({
  ...row, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(), createdAt: row.createdAt.toISOString(),
});
const summary = `SELECT c.*, p."participantCount", p."viewerJoined" FROM (
  SELECT ${columns}, to_jsonb(ch)->>'description' AS description, to_jsonb(ch)->>'badge_label' AS "badgeLabel"
  FROM app.challenges ch WHERE is_published
) c CROSS JOIN LATERAL (
  SELECT count(*)::int AS "participantCount", coalesce(bool_or(player_id = $1), false) AS "viewerJoined"
    FROM app.challenge_participants WHERE challenge_id = c.id
) p`;

export class PostgresChallengeStore implements ChallengeStore {
  constructor(private readonly appPool: Pool, private readonly servicePool: Pool) {}

  async list(actor: string, filters: ChallengeFilters, now: Date) {
    const { rows } = await serviceConnection(this.servicePool).query<SummaryRow>(
      `${summary}
        WHERE ($2::uuid IS NULL OR c."clubId" = $2)
          AND ($3::text IS NULL OR (c.city = $3 AND c.state = $4))
          AND ($5::text IS NULL OR c.cadence = $5) AND ($6::text IS NULL OR c.metric = $6)
          AND ($7 = 'all' OR $7 = CASE WHEN c."endsAt" <= $8 THEN 'ended'
            WHEN c."startsAt" > $8 THEN 'upcoming' ELSE 'active' END)
          AND ($9::bool IS NULL OR p."viewerJoined" = $9)`,
      [actor, filters.clubId, filters.city, filters.state, filters.cadence, filters.metric, filters.status, now, filters.joined],
    );
    return rows.map(toChallenge);
  }

  async get(id: string, actor: string) {
    const { rows: [row] } = await serviceConnection(this.servicePool).query<SummaryRow>(
      `${summary} WHERE c.id = $2`, [actor, id],
    );
    return row && toChallenge(row);
  }

  async create(challenge: Challenge) {
    const db = serviceConnection(this.servicePool);
    const extended = challenge.description !== null || challenge.badgeLabel !== null
      || !legacyChallengeMetrics.some((metric) => metric === challenge.metric);
    if (extended && !await hasPointLedger(db)) throw new ApiError("CHALLENGE_SCHEMA_UNAVAILABLE");
    const { rows: [row] } = await db.query<Row>(
      `INSERT INTO app.challenges (id, title, metric, target, cadence, club_id, city, state, starts_at, ends_at, is_published
          ${extended ? ", description, badge_label" : ""})
        SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11 ${extended ? ", $12, $13" : ""} WHERE $6::uuid IS NULL OR EXISTS (
          SELECT FROM app.clubs WHERE id = $6 AND is_active AND is_public
        ) RETURNING ${columns}, ${extended ? 'description, badge_label AS "badgeLabel"' : 'NULL AS description, NULL AS "badgeLabel"'}`,
      [challenge.id, challenge.title, challenge.metric, challenge.target, challenge.cadence,
        challenge.clubId, challenge.city, challenge.state, challenge.startsAt, challenge.endsAt, challenge.isPublished,
        ...(extended ? [challenge.description, challenge.badgeLabel] : [])],
    );
    if (!row) throw new ApiError("CLUB_NOT_FOUND");
    return toChallenge(row);
  }

  async join(id: string, actor: string, now: Date) {
    const db = serviceConnection(this.servicePool);
    const { rows: [row] } = await db.query<{ ended: boolean; inserted: boolean }>(
      `WITH challenge AS (
          SELECT id, ends_at <= greatest($3::timestamptz, statement_timestamp()) AS ended
          FROM app.challenges WHERE id = $1 AND is_published
        ), joined AS (
          INSERT INTO app.challenge_participants (challenge_id, player_id)
          SELECT id, $2 FROM challenge WHERE NOT ended
          ON CONFLICT (challenge_id, player_id) DO NOTHING RETURNING 1
        )
        SELECT ended, EXISTS (SELECT FROM joined) AS inserted FROM challenge`, [id, actor, now],
    );
    if (!row) throw new ApiError("CHALLENGE_NOT_FOUND");
    if (row.ended) throw new ApiError("CHALLENGE_ENDED");
    if (!row.inserted) throw new ApiError("CHALLENGE_ALREADY_JOINED");
  }

  leave(id: string, actor: string) {
    return phaseAsUser(this.appPool, actor, async (db) => {
      const { rows: [row] } = await db.query<{ published: boolean; removed: boolean }>(
        `WITH challenge AS (SELECT id FROM app.challenges WHERE id = $1 AND is_published),
          removed AS (
            DELETE FROM app.challenge_participants p USING challenge c
            WHERE p.challenge_id = c.id AND p.player_id = $2 RETURNING p.challenge_id
          )
          SELECT EXISTS (SELECT FROM challenge) AS published, EXISTS (SELECT FROM removed) AS removed`, [id, actor],
      );
      if (!row.published) throw new ApiError("CHALLENGE_NOT_FOUND");
      if (!row.removed) throw new ApiError("CHALLENGE_NOT_JOINED");
    });
  }

  async participants(id: string) {
    const { rows } = await serviceConnection(this.servicePool).query<{ player_id: string }>(
      "SELECT player_id FROM app.challenge_participants WHERE challenge_id = $1", [id],
    );
    return rows.map((row) => row.player_id);
  }
}
