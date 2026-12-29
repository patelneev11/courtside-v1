import type { Pool } from "pg";
import { SCORING_ALGORITHM_DOC, type ScoreWindow, type ScoringEvent } from "../scoring.js";
import { ApiError } from "../schemas/auth.js";
import type { ActivityLog, ActivityStore, Comment, Post, Scope, ScoringVenue, VerifiedRating } from "./activity-store.js";
import { hasPointLedger } from "./leaderboard-point-ledger.js";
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
  constructor(private readonly appPool: Pool, private readonly servicePool: Pool) {}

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
      const db = serviceConnection(this.servicePool);
      const writePoints = await hasPointLedger(db);
      const saved = await phaseAsUser(this.appPool, log.ownerId, async (db) => {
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
        await db.query(`INSERT INTO app.leaderboard_point_ledger (player_id, source_type, source_id, points, club_id, city, state, occurred_at)
          SELECT $1, 'session_logged', $2, $3, c.id, c.city, c.state, $4 FROM (SELECT $5::uuid AS id) link
          LEFT JOIN app.court_bookings b ON b.id = link.id
          LEFT JOIN app.clubs c ON c.id = b.club_id
          ON CONFLICT (player_id, source_type, source_id) DO NOTHING`,
        [saved.ownerId, saved.id, SCORING_ALGORITHM_DOC.pointLedger.session_logged, saved.endsAt, bookingId ?? null]);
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

  async scoringEvents(window: ScoreWindow, venues?: ScoringVenue[], playerIds?: string[], includeLedger = false) {
    if (window.start > window.end || venues?.length === 0 || playerIds?.length === 0) return [];
    const db = serviceConnection(this.servicePool);
    const ledger = includeLedger && await hasPointLedger(db);
    const values = [window.start, window.end, playerIds ?? null, venues?.map((v) => v.clubId) ?? null,
      venues?.[0]?.courtId ? venues.map((v) => v.courtId) : null];
    const { rows } = await db.query<ScoringEvent>(
      `WITH events AS (
        SELECT s.id AS source_id, s.player_id AS "playerId", 'session' AS kind, s.starts_at AS "startsAt", s.ends_at AS at, NULL AS won
        FROM app.session_logs s
        LEFT JOIN app.matches m ON m.id = s.match_id
        LEFT JOIN app.court_bookings b ON b.id = COALESCE(s.booking_id, m.court_booking_id) AND b.status = 'confirmed'
        LEFT JOIN app.coach_lessons l ON l.id = s.lesson_id AND l.status = 'confirmed'
        WHERE NOT s.is_flagged AND s.starts_at >= $1 AND s.ends_at <= $2
          AND ($3::uuid[] IS NULL OR s.player_id = ANY($3))
          AND ($4::uuid[] IS NULL OR COALESCE(b.club_id, l.club_id) = ANY($4))
          AND ($5::uuid[] IS NULL OR COALESCE(b.court_id, l.court_id) = ANY($5))
        UNION ALL
        SELECT m.id, p.id AS "playerId", 'match', NULL, m.confirmed_at, coalesce(bool_or(m.winner_id = p.captain), false)
        FROM app.matches m
        CROSS JOIN LATERAL (VALUES (m.player_a_id, m.player_a_id),
          (m.partner_a_id, m.player_a_id), (m.player_b_id, m.player_b_id),
          (m.partner_b_id, m.player_b_id)) AS p(id, captain)
        LEFT JOIN app.court_bookings b ON b.id = m.court_booking_id AND b.status = 'confirmed'
        WHERE m.status = 'confirmed' AND m.confirmed_at BETWEEN $1 AND $2 AND p.id IS NOT NULL
          AND ($3::uuid[] IS NULL OR p.id = ANY($3))
          AND ($4::uuid[] IS NULL OR b.club_id = ANY($4))
          AND ($5::uuid[] IS NULL OR b.court_id = ANY($5))
        GROUP BY m.id, p.id
      )
      SELECT e."playerId", e.kind, e."startsAt", e.at, e.won
        ${ledger ? `, CASE WHEN e.kind = 'session' THEN coalesce(points.session, $6)
          ELSE coalesce(points.played, $7) + CASE WHEN e.won THEN coalesce(points.win, $8) ELSE 0 END END AS points` : ""}
      FROM events e
      ${ledger ? `LEFT JOIN LATERAL (
        SELECT max(l.points) FILTER (WHERE l.source_type = 'session_logged') AS session,
          max(l.points) FILTER (WHERE l.source_type = 'match_played') AS played,
          max(l.points) FILTER (WHERE l.source_type = 'match_win') AS win
        FROM app.leaderboard_point_ledger l WHERE l.player_id = e."playerId" AND l.source_id = e.source_id
          AND l.occurred_at BETWEEN $1 AND $2
      ) points ON true
      UNION ALL
      SELECT l.player_id, 'points', NULL, l.occurred_at, NULL, l.points
      FROM app.leaderboard_point_ledger l
      WHERE l.source_type IN ('challenge_completed', 'gauntlet_win') AND l.occurred_at BETWEEN $1 AND $2
        AND ($3::uuid[] IS NULL OR l.player_id = ANY($3)) AND ($4::uuid[] IS NULL OR l.club_id = ANY($4))
        AND $5::uuid[] IS NULL` : ""}`,
      ledger ? [...values, SCORING_ALGORITHM_DOC.pointLedger.session_logged, SCORING_ALGORITHM_DOC.pointLedger.match_played,
        SCORING_ALGORITHM_DOC.pointLedger.match_win] : values,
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
