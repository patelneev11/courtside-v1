import type { Pool } from "pg";
import { ApiError } from "../schemas/auth.js";
import type { ChallengeFilters } from "../schemas/challenges.js";
import { challengeType, matchesChallenge, type Challenge, type ChallengeStore } from "./challenge-store.js";
import { phaseAsUser } from "./postgres-phase-transaction.js";
import { serviceConnection } from "./service-transaction.js";

type Row = { id: string; name: string; metric: string; cadence: string; clubId: string | null;
  courtName: string | null; city: string | null; state: string | null; startsAt: Date; endsAt: Date };
const select = `SELECT id, title AS name, metric, cadence, club_id AS "clubId",
  to_jsonb(ch)->>'court_name' AS "courtName", city, state, starts_at AS "startsAt", ends_at AS "endsAt"
  FROM app.challenges ch WHERE is_published AND (club_id IS NULL OR EXISTS (
    SELECT FROM app.clubs WHERE id = ch.club_id AND is_active AND is_public
  ))`;

function toChallenge(row: Row): Challenge | undefined {
  const type = challengeType(row.metric, row.clubId);
  if (!type || (type === "club_hours" && row.courtName)) return;
  const { startsAt, endsAt } = row;
  const midnight = startsAt.toISOString().endsWith("T00:00:00.000Z");
  const window = row.cadence === "weekly" && midnight && startsAt.getUTCDay() === 1
      && +endsAt === +startsAt + 7 * 86_400_000 ? "weekly"
    : row.cadence === "monthly" && midnight && startsAt.getUTCDate() === 1
      && +endsAt === Date.UTC(startsAt.getUTCFullYear(), startsAt.getUTCMonth() + 1, 1) ? "monthly" : "custom";
  const base = { id: row.id, name: row.name, type, window, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() } as const;
  if (row.clubId) return row.courtName
    ? { ...base, scope: "court", clubId: row.clubId, courtName: row.courtName }
    : { ...base, scope: "club", clubId: row.clubId };
  if (row.city && row.state) return { ...base, scope: "city", city: row.city, state: row.state };
  return { ...base, scope: "public" };
}

export class PostgresChallengeStore implements ChallengeStore {
  constructor(private readonly appPool: Pool, private readonly servicePool: Pool) {}

  async list(filters: ChallengeFilters, now: Date) {
    const { rows } = await serviceConnection(this.servicePool).query<Row>(select);
    return rows.map(toChallenge).filter((row): row is Challenge => !!row && matchesChallenge(row, filters, now));
  }

  async get(id: string) {
    const { rows: [row] } = await serviceConnection(this.servicePool).query<Row>(`${select} AND ch.id = $1`, [id]);
    return row && toChallenge(row);
  }

  async enrollment(id: string, actor: string) {
    if (!await this.get(id)) throw new ApiError("CHALLENGE_NOT_FOUND");
    const { rows: [row] } = await phaseAsUser(this.appPool, actor, (db) => db.query<{ created_at: Date }>(
      "SELECT created_at FROM app.challenge_participants WHERE challenge_id = $1 AND player_id = $2", [id, actor],
    ));
    return row && { challengeId: id, joinedAt: row.created_at.toISOString() };
  }

  async join(id: string, actor: string, now: Date) {
    if (!await this.get(id)) throw new ApiError("CHALLENGE_NOT_FOUND");
    return phaseAsUser(this.appPool, actor, async (db) => {
      const { rows: [challenge] } = await db.query<{ ended: boolean }>(
        "SELECT ends_at <= greatest($2::timestamptz, statement_timestamp()) AS ended FROM app.challenges WHERE id = $1", [id, now],
      );
      if (!challenge) throw new ApiError("CHALLENGE_NOT_FOUND");
      if (challenge.ended) throw new ApiError("CHALLENGE_ENROLLMENT_CLOSED");
      const { rows: [inserted] } = await db.query<{ created_at: Date }>(
        `INSERT INTO app.challenge_participants (challenge_id, player_id)
         SELECT id, $2 FROM app.challenges WHERE id = $1 AND ends_at > statement_timestamp()
         ON CONFLICT (challenge_id, player_id) DO NOTHING RETURNING created_at`, [id, actor],
      );
      const enrollment = inserted ?? (await db.query<{ created_at: Date }>(
        "SELECT created_at FROM app.challenge_participants WHERE challenge_id = $1 AND player_id = $2", [id, actor],
      )).rows[0];
      if (!enrollment) throw new ApiError("CHALLENGE_ENROLLMENT_CLOSED");
      return { challengeId: id, joinedAt: enrollment.created_at.toISOString() };
    });
  }

  async leave(id: string, actor: string) {
    if (!await this.get(id)) throw new ApiError("CHALLENGE_NOT_FOUND");
    await phaseAsUser(this.appPool, actor, (db) =>
      db.query("DELETE FROM app.challenge_participants WHERE challenge_id = $1 AND player_id = $2", [id, actor]));
  }

  async participants(id: string) {
    const { rows } = await serviceConnection(this.servicePool).query<{ playerId: string; joinedAt: Date }>(
      'SELECT player_id AS "playerId", created_at AS "joinedAt" FROM app.challenge_participants WHERE challenge_id = $1', [id],
    );
    return rows;
  }
}
