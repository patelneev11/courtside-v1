import type { Pool } from "pg";
import type { ChallengeType, ScoreWindow, ScoringEvent } from "../scoring.js";
import { ApiError } from "../schemas/auth.js";
import type { ActivityLog, ActivityStore, Comment, Post, Scope, ScoringVenue, VerifiedRating } from "./activity-store.js";
import { hasPointLedger, pointAwards } from "./leaderboard-point-ledger.js";
import { phaseAsUser } from "./postgres-phase-transaction.js";
import { serviceConnection } from "./service-transaction.js";

type Timestamped<T> = Omit<T, "createdAt"> & { createdAt: Date };
type LogRow = Omit<Timestamped<ActivityLog>, "startsAt" | "endsAt"> & { startsAt: Date; endsAt: Date };
const logFields = `s.id, s.player_id AS "ownerId", s.starts_at AS "startsAt", s.ends_at AS "endsAt",
  h.distance_meters AS "distanceMeters", h.active_calories AS "caloriesBurned", s.created_at AS "createdAt"`;
const postFields = `id, author_id AS "authorId", body AS text, created_at AS "createdAt",
  CASE visibility WHEN 'only_me' THEN 'private' ELSE 'community' END AS visibility`;
const commentFields = `id, author_id AS "authorId", body AS text, created_at AS "createdAt"`;
const withDate = <T extends { createdAt: Date }>(row: T) => ({ ...row, createdAt: row.createdAt.toISOString() });
const toLog = (row: LogRow): ActivityLog => ({
  ...withDate(row), startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(),
  distanceMeters: row.distanceMeters === null ? null : Number(row.distanceMeters),
  caloriesBurned: row.caloriesBurned === null ? null : Number(row.caloriesBurned),
});

export class PostgresActivityStore implements ActivityStore {
  readonly scoringNames?: (playerIds: string[]) => Promise<Map<string, string | null>>;

  constructor(private readonly appPool: Pool, private readonly servicePool: Pool, authPool?: Pool) {
    if (authPool) this.scoringNames = async (playerIds) => {
      if (!playerIds.length) return new Map();
      const { rows } = await authPool.query<{ id: string; name: string | null }>(
        "SELECT id, name FROM app.users WHERE id = ANY($1::uuid[])", [playerIds],
      );
      return new Map(rows.map(({ id, name }) => [id, name]));
    };
  }

  hasActivityHealthConsent(actor: string) {
    return phaseAsUser(this.appPool, actor, async (db) => (await db.query(
      `SELECT 1 FROM app.consent_records WHERE user_id = $1 AND purpose = 'health_data' AND revoked_at IS NULL
        AND app.current_user_is_screened_adult()`, [actor],
    )).rows.length > 0);
  }

  async blocked(a: string, b: string) {
    return a !== b && (await serviceConnection(this.servicePool).query(
      `SELECT 1 FROM app.blocks WHERE (blocker_id = $1 AND blocked_id = $2)
        OR (blocker_id = $2 AND blocked_id = $1)`, [a, b],
    )).rows.length > 0;
  }

  logs(actor: string) {
    return phaseAsUser(this.appPool, actor, async (db) => (await db.query<LogRow>(
      `SELECT ${logFields} FROM app.session_logs s LEFT JOIN app.session_health_metrics h ON h.session_id = s.id
        WHERE s.player_id = $1`, [actor],
    )).rows.map(toLog));
  }

  log(id: string, actor: string) {
    return phaseAsUser(this.appPool, actor, async (db) => {
      const { rows: [row] } = await db.query<LogRow>(
        `SELECT ${logFields} FROM app.session_logs s LEFT JOIN app.session_health_metrics h ON h.session_id = s.id
          WHERE s.id = $1 AND s.player_id = $2`, [id, actor],
      );
      return row && toLog(row);
    });
  }

  async createLog(log: ActivityLog, bookingId?: string) {
    try {
      const service = serviceConnection(this.servicePool);
      const writePoints = bookingId && await hasPointLedger(service);
      const saved = await phaseAsUser(this.appPool, log.ownerId, async (db) => {
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`activity-session:${log.ownerId}`]);
        const { rowCount } = await db.query(
          `SELECT FROM app.session_logs WHERE player_id = $1 AND (
            booking_id = $4 OR (($4::uuid IS NULL OR booking_id IS NOT NULL)
              AND starts_at < $3 AND ends_at > $2)) LIMIT 1`,
          [log.ownerId, log.startsAt, log.endsAt, bookingId ?? null],
        );
        if (rowCount) throw new ApiError("SESSION_CONFLICT");
        const { rows: [row] } = await db.query<{ id: string; created_at: Date; starts_at: Date; ends_at: Date }>(
          `INSERT INTO app.session_logs (player_id, session_type, starts_at, ends_at, booking_id)
            SELECT $1, 'practice', $2, $3, $4 WHERE $4::uuid IS NULL OR EXISTS (
              SELECT FROM app.court_bookings WHERE id = $4 AND player_id = $1 AND status = 'confirmed'
                AND starts_at <= $2 AND ends_at >= $3
            ) RETURNING id, created_at, starts_at, ends_at`,
          [log.ownerId, log.startsAt, log.endsAt, bookingId ?? null],
        );
        if (!row) throw new ApiError("BOOKING_NOT_FOUND");
        if (log.distanceMeters !== null || log.caloriesBurned !== null) await db.query(
          `INSERT INTO app.session_health_metrics (session_id, player_id, provider, distance_meters, active_calories)
            VALUES ($1, $2, 'manual', $3, $4)`, [row.id, log.ownerId, log.distanceMeters, log.caloriesBurned],
        );
        return { ...log, id: row.id, createdAt: row.created_at.toISOString(),
          startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString() };
      });
      if (writePoints) {
        try {
          await service.query(`INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points, club_id, city, state, occurred_at)
            SELECT $1, 'session_logged', $2, $3, c.id, c.city, c.state, $4 FROM (SELECT $5::uuid AS id) link
            LEFT JOIN app.court_bookings b ON b.id = link.id
            LEFT JOIN app.clubs c ON c.id = b.club_id
            ON CONFLICT (player_id, source_type, source_id) DO NOTHING`,
          [log.ownerId, saved.id, pointAwards.session_logged, saved.endsAt, bookingId]);
        } catch (error) {
          await phaseAsUser(this.appPool, log.ownerId, (db) => db.query(
            "DELETE FROM app.session_logs WHERE id = $1 AND player_id = $2", [saved.id, log.ownerId],
          ));
          throw error;
        }
      }
      return saved;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "42501") {
        throw new ApiError("CONSENT_REQUIRED");
      }
      throw error;
    }
  }

  posts(actor: string) {
    return phaseAsUser(this.appPool, actor, async (db) => (await db.query<Timestamped<Post>>(
      `SELECT ${postFields} FROM app.feed_posts WHERE visibility IN ('only_me', 'public') AND body IS NOT NULL`,
    )).rows.map(withDate));
  }

  post(id: string, actor: string) {
    return phaseAsUser(this.appPool, actor, async (db) => {
      const { rows: [row] } = await db.query<Timestamped<Post>>(
        `SELECT ${postFields} FROM app.feed_posts WHERE id = $1 AND visibility IN ('only_me', 'public') AND body IS NOT NULL`, [id],
      );
      return row && withDate(row);
    });
  }

  createPost(post: Post) {
    return phaseAsUser(this.appPool, post.authorId, async (db) => withDate((await db.query<Timestamped<Post>>(
      `INSERT INTO app.feed_posts (author_id, body, visibility) VALUES ($1, $2, $3) RETURNING ${postFields}`,
      [post.authorId, post.text, post.visibility === "private" ? "only_me" : "public"],
    )).rows[0]));
  }

  deletePost(id: string, actor: string) {
    return phaseAsUser(this.appPool, actor, async (db) => {
      await db.query("DELETE FROM app.feed_posts WHERE id = $1 AND author_id = $2", [id, actor]);
    });
  }

  kudos(postId: string, actor: string) {
    return phaseAsUser(this.appPool, actor, async (db) => (await db.query<{ user_id: string }>(
      "SELECT user_id FROM app.kudos WHERE post_id = $1", [postId],
    )).rows.map(({ user_id }) => user_id));
  }

  setKudos(postId: string, actor: string, present: boolean) {
    return phaseAsUser(this.appPool, actor, async (db) => {
      if (present) await db.query(
        `INSERT INTO app.kudos (post_id, user_id)
          SELECT id, $2 FROM app.feed_posts WHERE id = $1 AND visibility = 'public' ON CONFLICT DO NOTHING`, [postId, actor],
      );
      else await db.query(
        `DELETE FROM app.kudos WHERE post_id = $1 AND user_id = $2
          AND EXISTS (SELECT 1 FROM app.feed_posts WHERE id = $1 AND visibility = 'public')`, [postId, actor],
      );
    });
  }

  comments(postId: string, actor: string) {
    return phaseAsUser(this.appPool, actor, async (db) => (await db.query<Timestamped<Comment>>(
      `SELECT ${commentFields} FROM app.feed_comments WHERE post_id = $1`, [postId],
    )).rows.map(withDate));
  }

  createComment(postId: string, comment: Comment) {
    return phaseAsUser(this.appPool, comment.authorId, async (db) => {
      const { rows: [row] } = await db.query<Timestamped<Comment>>(
        `INSERT INTO app.feed_comments (post_id, author_id, body)
          SELECT id, $2, $3 FROM app.feed_posts WHERE id = $1 AND visibility = 'public' RETURNING ${commentFields}`,
        [postId, comment.authorId, comment.text],
      );
      if (!row) throw new ApiError("POST_NOT_FOUND");
      return withDate(row);
    });
  }

  scoringVenues(scope: Scope, actor: string) {
    const venue = "city" in scope
      ? { filter: "club.city = $1 AND club.state = $2", values: [scope.city, scope.state], court: false }
      : { filter: "club.id = $1" + (scope.courtName ? " AND court.name = $2" : ""),
        values: scope.courtName ? [scope.clubId, scope.courtName] : [scope.clubId], court: !!scope.courtName };
    return phaseAsUser(this.appPool, actor, async (db) => {
      const { rows } = await db.query<ScoringVenue>(
        `SELECT club.id AS "clubId", ${venue.court ? "court.id" : "NULL::uuid"} AS "courtId"
          FROM app.clubs club ${venue.court ? "JOIN app.courts court ON court.club_id = club.id AND court.is_active" : ""}
          WHERE club.is_active AND club.is_public AND ${venue.filter}`, venue.values,
      );
      return rows;
    });
  }

  async ranked(scope: Scope, actor: string) {
    const ids = await this.scoringVenues(scope, actor);
    if (!ids.length) return undefined;
    const court = "clubId" in scope && !!scope.courtName;
    const { rows } = await this.servicePool.query<VerifiedRating>(
      `SELECT DISTINCT ON (h.player_id) h.player_id AS "playerId", h.rating_after::float8 AS "courtsideRating"
        FROM app.rating_history h JOIN app.matches m ON m.id = h.match_id
        JOIN app.court_bookings b ON b.id = m.court_booking_id
        WHERE m.status = 'confirmed' AND m.partner_a_id IS NULL AND m.partner_b_id IS NULL
          AND b.status = 'confirmed' AND ${court ? "b.court_id" : "b.club_id"} = ANY($1::uuid[])
        ORDER BY h.player_id, h.applied_at DESC, h.id DESC`,
      [ids.map((row) => court ? row.courtId : row.clubId)],
    );
    return rows;
  }

  async scoringEvents(window: ScoreWindow, type: ChallengeType, venues: ScoringVenue[] | undefined, playerIds: string[], viewerId: string) {
    if (!playerIds.length || venues?.length === 0) return [];
    const db = serviceConnection(this.servicePool);
    const values = [window.start, window.end, playerIds, viewerId, venues?.map((v) => v.clubId) ?? null,
      venues?.[0]?.courtId ? venues.map((v) => v.courtId) : null];
    const { rows } = await db.query<ScoringEvent>(
      `WITH eligible AS MATERIALIZED (
        SELECT p.id FROM unnest($3::uuid[]) p(id)
        JOIN app.users u ON u.id = p.id
        JOIN app.leaderboard_settings settings ON settings.player_id = p.id AND settings.is_visible
        WHERE NOT u.is_minor AND u.age_screened_at IS NOT NULL
          AND EXISTS (SELECT FROM app.user_roles WHERE user_id = p.id AND role = 'player')
          AND NOT EXISTS (SELECT FROM app.blocks
            WHERE (blocker_id = $4 AND blocked_id = p.id) OR (blocker_id = p.id AND blocked_id = $4))
      )
      ${type === "verified_wins" ? `
      SELECT m.id, p.id AS "playerId", 'match' AS kind,
        COALESCE(m.scheduled_ends_at, m.confirmed_at) AS at, m.confirmed_at AS "qualifiedAt"
      FROM app.matches m
      JOIN eligible p ON p.id = m.winner_id OR p.id = CASE WHEN m.winner_id = m.player_a_id THEN m.partner_a_id ELSE m.partner_b_id END
      LEFT JOIN app.court_bookings b ON b.id = m.court_booking_id AND b.status = 'confirmed'
      WHERE m.status = 'confirmed' AND COALESCE(m.scheduled_ends_at, m.confirmed_at) >= $1
        AND COALESCE(m.scheduled_ends_at, m.confirmed_at) < $2
        AND ($5::uuid[] IS NULL OR b.club_id = ANY($5))
        AND ($6::uuid[] IS NULL OR b.court_id = ANY($6))` : `
      SELECT s.id, s.player_id AS "playerId", 'session' AS kind, s.starts_at AS "startsAt", s.ends_at AS at,
        greatest(s.created_at, s.ends_at, coalesce(m.confirmed_at, s.ends_at)) AS "qualifiedAt",
        s.source IN ('apple_health', 'health_connect') OR m.id IS NOT NULL AS verified,
        CASE WHEN b.id IS NOT NULL THEN 'booking:' || b.id WHEN l.id IS NOT NULL THEN 'lesson:' || l.id
          WHEN m.id IS NOT NULL THEN 'match-session:' || m.id END AS link
      FROM eligible p JOIN app.session_logs s ON s.player_id = p.id
      LEFT JOIN app.matches m ON m.id = s.match_id AND m.status = 'confirmed'
        AND s.player_id IN (m.player_a_id, m.player_b_id, m.partner_a_id, m.partner_b_id)
      LEFT JOIN app.court_bookings b ON b.id = COALESCE(s.booking_id, m.court_booking_id) AND b.status = 'confirmed'
        AND (b.player_id = s.player_id OR b.id = m.court_booking_id)
        AND b.starts_at <= s.starts_at AND b.ends_at >= s.ends_at
      LEFT JOIN app.coach_lessons l ON l.id = s.lesson_id AND l.status IN ('confirmed', 'completed')
        AND l.player_id = s.player_id AND l.starts_at <= s.starts_at AND l.ends_at >= s.ends_at
      WHERE NOT s.is_flagged AND s.session_type <> 'fitness' AND s.ends_at >= $1 AND s.ends_at < $2
        AND s.ends_at <= s.starts_at + interval '12 hours'
        AND (s.match_id IS NULL OR m.id IS NOT NULL)
        AND CASE WHEN s.source IN ('apple_health', 'health_connect')
          THEN s.external_id IS NOT NULL AND EXISTS (SELECT FROM app.consent_records
            WHERE user_id = s.player_id AND purpose = 'health_data' AND revoked_at IS NULL)
          ELSE b.id IS NOT NULL OR l.id IS NOT NULL OR m.id IS NOT NULL END
        AND ($5::uuid[] IS NULL OR COALESCE(b.club_id, l.club_id) = ANY($5))
        AND ($6::uuid[] IS NULL OR COALESCE(b.court_id, l.court_id) = ANY($6))`}`,
      values,
    );
    return rows;
  }

  visible(actor: string) {
    return phaseAsUser(this.appPool, actor, async (db) => (await db.query(
      "SELECT 1 FROM app.leaderboard_settings WHERE player_id = $1 AND is_visible", [actor],
    )).rows.length > 0);
  }

  setVisible(actor: string, visible: boolean) {
    return phaseAsUser(this.appPool, actor, async (db) => {
      await db.query(`INSERT INTO app.leaderboard_settings (player_id, is_visible) VALUES ($1, $2)
        ON CONFLICT (player_id) DO UPDATE SET is_visible = EXCLUDED.is_visible`, [actor, visible]);
    });
  }
}
