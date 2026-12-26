import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { AccountRecord } from "../db/types.js";
import { ApiError } from "../schemas/auth.js";
import {
  authorizeReplay, dispatch, eligible, standingDelta, type Block, type CompeteTransaction, type Division,
  type Enrollment, type League, type Match, type Player, type Proposal, type RatedMatch, type Run,
  type SandboxEnrollmentPayments, type Score, type Standing,
} from "./domain.js";
import { roundRobin } from "./pairings.js";
import type { Action, CompeteStore, Result } from "./routes.js";

const matchColumns = `m.id, m.source, m.status, m.division_id "divisionId", m.player_a_id "playerAId", m.player_b_id "playerBId",
  m.scheduled_starts_at "scheduledStartsAt", m.scheduled_ends_at "scheduledEndsAt", m.court_booking_id "courtBookingId",
  m.winner_id "winnerId", m.confirmed_at "confirmedAt"`;
const matchBase = `SELECT ${matchColumns}, p.window_starts_at "windowStartsAt", p.window_ends_at "windowEndsAt"
  FROM app.matches m LEFT JOIN app.weekly_pairings p ON p.id = m.pairing_id LEFT JOIN app.divisions d ON d.id=m.division_id
  WHERE m.source IN ('league','gauntlet') AND m.player_a_id IS NOT NULL AND m.player_b_id IS NOT NULL
    AND m.partner_a_id IS NULL AND m.partner_b_id IS NULL
    AND (m.division_id IS NULL OR (d.format='singles' AND NOT d.is_junior))`;
const runColumns = `id, player_id "playerId", status, current_match_id "currentMatchId",
  completed_matches "completedMatches", created_at "createdAt", updated_at "updatedAt"`;
const enrollColumns = `e.id, e.division_id "divisionId", e.status`;
const contextOperation = (kind: string, id: string) => `block-context:${kind}:${id}`;
const namespace = "phase3:";
const lockMutations = "SELECT pg_advisory_xact_lock(hashtextextended('courtside-phase3-mutations', 0))";

export class PostgresCompeteStore implements CompeteStore {
  constructor(private readonly pool: Pool, private readonly payments?: SandboxEnrollmentPayments) {}

  async generateWeeklyPairings(divisionId: string, week: number) {
    if (!Number.isInteger(week) || week < 1 || week > 8) throw new ApiError("VALIDATION_ERROR");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE courtside_service");
      await client.query(lockMutations);
      const { rows: [window] } = await client.query<{ starts: Date; ends: Date }>(`
        SELECT (s.starts_on+($2::int-1)*7)::timestamp AT TIME ZONE 'UTC' starts,
          least(s.ends_on,s.starts_on+$2::int*7)::timestamp AT TIME ZONE 'UTC' ends
        FROM app.divisions d JOIN app.seasons s ON s.id=d.season_id
        WHERE d.id=$1 AND d.format='singles' AND NOT d.is_junior AND s.status='active'
          AND s.starts_on+($2::int-1)*7<s.ends_on`, [divisionId, week]);
      if (!window) throw new ApiError("DIVISION_NOT_FOUND");
      const { rows: eligible } = await client.query<{ playerId: string; paired: boolean }>(`
        SELECT e.player_id "playerId", EXISTS (SELECT FROM app.weekly_pairings p WHERE p.division_id=e.division_id
           AND p.week_number=$2 AND e.player_id IN (p.player_a_id,p.player_b_id)) paired
        FROM app.enrollments e JOIN app.users u ON u.id=e.player_id
        WHERE e.division_id=$1 AND e.status='confirmed' AND NOT u.is_minor AND u.age_screened_at IS NOT NULL
          AND EXISTS (SELECT FROM app.user_roles r WHERE r.user_id=e.player_id AND r.role='player')`,
      [divisionId, week]);
      const alreadyPaired = new Set(eligible.filter((row) => row.paired).map((row) => row.playerId));
      let created = 0;
      for (const [a, b] of roundRobin(eligible.map((row) => row.playerId), week)) {
        if (alreadyPaired.has(a) || alreadyPaired.has(b)) continue;
        const { rowCount } = await client.query(`
          WITH pairing AS (
            INSERT INTO app.weekly_pairings (division_id,week_number,player_a_id,player_b_id,window_starts_at,window_ends_at)
            SELECT $1,$2,$3,$4,$5,$6 WHERE NOT EXISTS (SELECT FROM app.blocks
              WHERE (blocker_id=$3 AND blocked_id=$4) OR (blocker_id=$4 AND blocked_id=$3))
            RETURNING id
          ) INSERT INTO app.matches (source,division_id,pairing_id,player_a_id,player_b_id)
          SELECT 'league',$1,id,$3,$4 FROM pairing`, [divisionId, week, a, b, window.starts, window.ends]);
        created += rowCount ?? 0;
      }
      await client.query("COMMIT");
      client.release();
      return created;
    } catch (error) {
      client.release(true);
      throw error;
    }
  }

  async execute(account: AccountRecord, action: Action): Promise<Result> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [account.id]);
      await client.query("SET LOCAL ROLE courtside_service");
      const tx = this.transaction(client, account.id);
      const idempotency = action.idempotency;
      if (idempotency) {
        const { rows: [lock] } = await client.query<{ acquired: boolean }>(
          "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) acquired",
          [JSON.stringify([namespace, account.id, idempotency.scope, idempotency.key])],
        );
        if (!lock.acquired) throw new ApiError("IDEMPOTENCY_IN_PROGRESS");
      }
      if (idempotency || action.name === "enrollment") {
        await client.query(lockMutations);
      } else {
        await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('courtside-phase3-mutations', 0))");
      }
      await eligible(account, action, tx);
      let outcome: Result;
      if (idempotency) {
        const scope = namespace + idempotency.scope;
        const { rows: [existing] } = await client.query<{ fingerprint: string; outcome: Result | null }>(`
          SELECT request_fingerprint fingerprint, response_body outcome FROM app.idempotency_keys
          WHERE user_id=$1 AND operation=$2 AND key=$3`, [account.id, scope, idempotency.key]);
        if (existing) {
          if (!existing.outcome) throw new ApiError("IDEMPOTENCY_IN_PROGRESS");
          await authorizeReplay(tx, account.id, action, existing.outcome);
          if (existing.fingerprint !== idempotency.fingerprint) throw new ApiError("IDEMPOTENCY_CONFLICT");
          outcome = existing.outcome;
          if (action.name === "enroll") {
            const id = (outcome.body as { id: string }).id;
            const enrollment = await dispatch(tx, account.id, { ...action, name: "enrollment", ids: [...action.ids, id] }, this.payments);
            outcome = { ...outcome, body: enrollment.body };
          }
        } else {
          await client.query(`INSERT INTO app.idempotency_keys (user_id,operation,key,request_fingerprint)
            VALUES ($1,$2,$3,$4)`, [account.id, scope, idempotency.key, idempotency.fingerprint]);
          outcome = await dispatch(tx, account.id, action, this.payments);
          const stored = action.name === "enroll" ? { ...outcome, body: { id: (outcome.body as { id: string }).id } } : outcome;
          await client.query(`UPDATE app.idempotency_keys SET response_body=$4,response_status=$5,completed_at=clock_timestamp()
            WHERE user_id=$1 AND operation=$2 AND key=$3`, [account.id, scope, idempotency.key, stored, outcome.status]);
        }
      } else {
        outcome = await dispatch(tx, account.id, action, this.payments);
      }
      await client.query("COMMIT");
      client.release();
      return outcome;
    } catch (error) {
      client.release(true);
      throw error;
    }
  }

  private transaction(client: PoolClient, actorId: string): CompeteTransaction {
    const list = async <T extends QueryResultRow>(sql: string, ...params: unknown[]) => (await client.query<T>(sql, params)).rows;
    const one = async <T extends QueryResultRow>(sql: string, ...params: unknown[]): Promise<T | undefined> =>
      (await list<T>(sql, ...params))[0];
    const write = async (sql: string, ...params: unknown[]) => { await client.query(sql, params); };
    const app = async <T>(run: () => Promise<T>) => {
      await write("SET LOCAL ROLE courtside_app");
      const result = await run();
      await write("SET LOCAL ROLE courtside_service");
      return result;
    };
    const playerCache = new Map<string, Player | undefined>();
    return {
      player: async (id) => {
        if (!id) return;
        if (!playerCache.has(id)) {
          const mayReadName = (await one<{ allowed: boolean }>(
            "SELECT has_column_privilege('app.player_profiles','display_name','SELECT') allowed",
          ))?.allowed;
          const row = await one<Player>(`SELECT u.id, (NOT u.is_minor AND u.age_screened_at IS NOT NULL) adult,
            ${mayReadName ? "COALESCE(NULLIF(pp.display_name,''),'Player')" : "'Player'"} "displayName",
            p.city, p.state, COALESCE((SELECT h.rating_before FROM app.rating_history h
              WHERE h.player_id=u.id ORDER BY h.applied_at,h.id LIMIT 1), pp.courtside_rating)::float8 seed
            FROM app.users u JOIN app.player_profiles pp ON pp.user_id=u.id
            LEFT JOIN app.partner_preferences p ON p.player_id=u.id AND p.is_active
            WHERE u.id=$1
              AND EXISTS (SELECT FROM app.user_roles WHERE user_id=u.id AND role='player')`, id);
          if (row && id === actorId) {
            const profile = await app(() => one<{ displayName: string | null; city: string | null; state: string | null }>(
              `SELECT display_name "displayName", home_city city, home_state state
                FROM app.player_profiles WHERE user_id=$1`, id,
            ));
            row.displayName = profile?.displayName || row.displayName;
            row.city = row.city ?? profile?.city ?? undefined;
            row.state = row.state ?? profile?.state ?? undefined;
          }
          playerCache.set(id, row);
        }
        return playerCache.get(id);
      },
      blocked: async (a, b) => !!await one(`SELECT 1 FROM app.blocks
        WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)`, a, b),
      leagues: () => app(() => list<League>(`SELECT DISTINCT ON (l.id) l.id,l.name,l.city,l.state,
        s.starts_on::timestamp AT TIME ZONE 'UTC' "startsAt",s.ends_on::timestamp AT TIME ZONE 'UTC' "endsAt",
        s.fee_cents "feeCents",s.currency FROM app.leagues l JOIN app.seasons s ON s.league_id=l.id
        WHERE l.is_public AND s.status NOT IN ('draft','cancelled')
        ORDER BY l.id,(s.status='enrolling') DESC,s.starts_on DESC,s.id`)),
      divisions: (leagueId) => app(() => list<Division>(`SELECT d.id,d.name,d.capacity,
        d.level_min::float8 "levelMin",d.level_max::float8 "levelMax",d.format,d.is_junior junior,
        (s.status='enrolling') enrolling,s.fee_cents "feeCents",s.currency FROM app.divisions d JOIN app.seasons s ON s.id=d.season_id
        JOIN app.leagues l ON l.id=s.league_id
        WHERE l.id=$1 AND l.is_public AND s.status NOT IN ('draft','cancelled')`, leagueId)),
      enrollments: (leagueId, playerId) => list<Enrollment>(`SELECT ${enrollColumns},s.fee_cents "feeCents",s.currency,
        (s.status IN ('completed','cancelled')) "seasonInactive" FROM app.enrollments e
        JOIN app.divisions d ON d.id=e.division_id JOIN app.seasons s ON s.id=d.season_id
        WHERE s.league_id=$1 AND e.player_id=$2`, leagueId, playerId),
      enrollmentCount: async (divisionId) => (await one<{ count: number }>(`SELECT count(*)::int count FROM app.enrollments
        WHERE division_id=$1 AND status IN ('pending','confirmed')`, divisionId))?.count ?? 0,
      enroll: async (divisionId, playerId, status, id) => (await one<Enrollment>(`
        INSERT INTO app.enrollments AS e (id,division_id,player_id,status) VALUES (COALESCE($4::uuid,gen_random_uuid()),$1,$2,$3)
        ON CONFLICT (division_id,player_id) DO UPDATE SET status=EXCLUDED.status
        RETURNING ${enrollColumns}`, divisionId, playerId, status, id))!,
      standings: (divisionId) => app(() => list<Standing>(`SELECT player_id "playerId",wins,losses,forfeits,points,
        sets_won "setsWon",sets_lost "setsLost",games_won "gamesWon",games_lost "gamesLost"
        FROM app.standings WHERE division_id=$1`, divisionId)),
      addStanding: async (divisionId, playerId, sets, playerA, won) => {
        const { wins, losses, points, setsWon, setsLost, gamesWon, gamesLost } = standingDelta(sets, playerA, won);
        await write(`INSERT INTO app.standings AS s (division_id,player_id,wins,losses,points,sets_won,sets_lost,games_won,games_lost)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (division_id,player_id) DO UPDATE SET
          wins=s.wins+EXCLUDED.wins, losses=s.losses+EXCLUDED.losses, points=s.points+EXCLUDED.points,
          sets_won=s.sets_won+EXCLUDED.sets_won, sets_lost=s.sets_lost+EXCLUDED.sets_lost,
          games_won=s.games_won+EXCLUDED.games_won,games_lost=s.games_lost+EXCLUDED.games_lost`,
        divisionId, playerId, wins, losses, points, setsWon, setsLost, gamesWon, gamesLost);
      },
      matches: (playerId) => app(() => list<Match>(`${matchBase} AND $1 IN (m.player_a_id,m.player_b_id)`, playerId)),
      match: (id) => one<Match>(`${matchBase} AND m.id=$1 AND $2 IN (m.player_a_id,m.player_b_id)`, id, actorId),
      createMatch: (a, b) => one<Match>(`INSERT INTO app.matches AS m (source,player_a_id,player_b_id)
        SELECT 'gauntlet',$1,$2 WHERE NOT EXISTS (SELECT FROM app.blocks
          WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1))
        RETURNING ${matchColumns}, NULL "windowStartsAt", NULL "windowEndsAt"`, a, b),
      updateMatch: (row) => write(`UPDATE app.matches SET status=$2,scheduled_starts_at=$3,scheduled_ends_at=$4,court_booking_id=$5,
        winner_id=$6,confirmed_at=$7 WHERE id=$1 AND $8 IN (player_a_id,player_b_id)`,
      row.id, row.status, row.scheduledStartsAt, row.scheduledEndsAt, row.courtBookingId, row.winnerId, row.confirmedAt, actorId),
      proposal: async (matchId) => {
        const row = await one<Omit<Proposal, "startsAt" | "endsAt"> & { startsAt: Date; endsAt: Date }>(`
          SELECT id,proposed_by "proposedByUserId",starts_at "startsAt",ends_at "endsAt",booking_id "bookingId"
          FROM app.match_schedule_proposals WHERE match_id=$1 AND status='pending' ORDER BY created_at DESC,id DESC LIMIT 1`, matchId);
        return row ? { ...row, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() } : null;
      },
      propose: async (matchId, actor, { startsAt, endsAt, bookingId }) => {
        await write(`UPDATE app.match_schedule_proposals SET status='replaced',resolved_at=clock_timestamp()
          WHERE match_id=$1 AND status='pending'`, matchId);
        await app(() => write(`INSERT INTO app.match_schedule_proposals (match_id,proposed_by,starts_at,ends_at,booking_id)
          VALUES ($1,$2,$3,$4,$5)`, matchId, actor, startsAt, endsAt, bookingId));
      },
      acceptProposal: (matchId, proposalId) => write(`UPDATE app.match_schedule_proposals SET status='accepted',resolved_at=clock_timestamp()
        WHERE match_id=$1 AND id=$2 AND status='pending' AND proposed_by<>$3`, matchId, proposalId, actorId),
      reports: async (matchId) => {
        const rows = await list<Score & { responder: string | null; respondedAt: Date | null; status: string }>(`
          SELECT reported_by "reportedByUserId",created_at "reportedAt",sets,confirm_by "confirmBy",
            responded_by responder, responded_at "respondedAt", status
          FROM app.match_score_confirmations WHERE match_id=$1 AND status<>'superseded' AND reported_by IS NOT NULL
          ORDER BY created_at,id LIMIT 2`, matchId);
        if (rows.length === 1 && rows[0].status === "confirmed" && rows[0].responder && rows[0].respondedAt) {
          const { responder, respondedAt, sets, confirmBy } = rows[0];
          return [rows[0], { reportedByUserId: responder, reportedAt: respondedAt, sets, confirmBy }];
        }
        return rows;
      },
      reportScore: async (matchId, actor, winner, sets, status) => {
        await write("UPDATE app.match_schedule_proposals SET status='replaced',resolved_at=clock_timestamp() WHERE match_id=$1 AND status='pending'", matchId);
        if (status !== "pending") await write(`UPDATE app.match_score_confirmations
          SET status=$2,responded_by=$3,responded_at=clock_timestamp() WHERE match_id=$1 AND status='pending'`, matchId, status, actor);
        if (status !== "confirmed") {
          await write(`INSERT INTO app.match_score_confirmations (match_id,reported_by,sets,winner_id,status)
            VALUES ($1,$2,$3,$4,$5)`, matchId, actor, JSON.stringify(sets), winner, status);
        }
      },
      bookingMatches: async (id, ownerId, starts, ends) => !!await one(`SELECT 1 FROM app.court_bookings
        WHERE id=$1 AND player_id=$2 AND status='confirmed' AND starts_at<=$3 AND ends_at>=$4 FOR SHARE`, id, ownerId, starts, ends),
      runs: (playerId) => playerId === actorId
        ? app(() => list<Run>(`SELECT ${runColumns} FROM app.gauntlet_runs WHERE player_id=$1`, playerId))
        : list<Run>(`SELECT ${runColumns} FROM app.gauntlet_runs
            WHERE ($1::uuid IS NULL AND status='matching') OR player_id=$1`, playerId),
      startRun: async (playerId) => (await one<Run>(`INSERT INTO app.gauntlet_runs (player_id) VALUES ($1) RETURNING ${runColumns}`, playerId))!,
      updateRun: async (run) => {
        const updated = await one<{ updatedAt: Date }>(`UPDATE app.gauntlet_runs SET status=$2,current_match_id=$3,completed_matches=$4
          WHERE id=$1 RETURNING updated_at "updatedAt"`, run.id, run.status, run.currentMatchId, run.completedMatches);
        if (updated) run.updatedAt = updated.updatedAt;
      },
      ratingMatches: () => list<RatedMatch>(`SELECT m.id,m.player_a_id a,m.player_b_id b,m.winner_id winner,m.confirmed_at at
        FROM app.matches m LEFT JOIN app.divisions d ON d.id=m.division_id WHERE m.status='confirmed' AND m.source IN ('league','gauntlet','playoff')
          AND m.partner_a_id IS NULL AND m.partner_b_id IS NULL AND m.player_a_id IS NOT NULL AND m.player_b_id IS NOT NULL
          AND (d.id IS NULL OR (d.format='singles' AND NOT d.is_junior))
        ORDER BY m.confirmed_at,m.id`),
      confirmationTime: async () => (await one<{ at: Date }>(`SELECT greatest(clock_timestamp(), max(confirmed_at) + interval '1 millisecond') at
        FROM app.matches WHERE status='confirmed'`))!.at,
      persistRating: async (playerId, item) => {
        await write(`INSERT INTO app.rating_history
          (player_id,match_id,algorithm_version,rating_before,rating_after,rated_matches,confidence,applied_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (player_id,match_id,algorithm_version) DO NOTHING`,
        playerId, item.matchId, item.algorithmVersion, item.ratingBefore, item.ratingAfter, item.ratedMatches, item.confidence, item.appliedAt);
        await write("UPDATE app.player_profiles SET courtside_rating=$2,rating_confidence=$3 WHERE user_id=$1",
          playerId, item.ratingAfter, item.confidence);
      },
      blocks: (actor) => app(() => list<Block>(`SELECT blocked_id "blockedId",created_at "createdAt" FROM app.blocks WHERE blocker_id=$1`, actor)),
      addBlock: async (actor, target, context) => {
        await app(() => write("INSERT INTO app.blocks (blocker_id,blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", actor, target));
        const operation = contextOperation(context.kind, context.id);
        const key = (await one<{ generation: string }>("SELECT created_at::text generation FROM app.blocks WHERE blocker_id=$1 AND blocked_id=$2", actor, target))!.generation;
        await write(`INSERT INTO app.idempotency_keys (user_id,operation,key,request_fingerprint) VALUES ($1,$2,$3,$4)
          ON CONFLICT DO NOTHING`, actor, operation, key, target);
        await write(`UPDATE app.idempotency_keys SET response_status=200,response_body='{}',completed_at=clock_timestamp()
          WHERE user_id=$1 AND operation=$2 AND key=$3 AND completed_at IS NULL`, actor, operation, key);
      },
      blockContext: async (actor, { kind, id }) => (await one<{ target: string }>(`
        SELECT b.blocked_id target FROM app.idempotency_keys k JOIN app.blocks b
          ON b.blocker_id=k.user_id AND b.blocked_id::text=k.request_fingerprint
        WHERE k.user_id=$1 AND k.operation=$2 AND k.completed_at>=b.created_at`, actor, contextOperation(kind, id)))?.target,
      removeBlock: (actor, target) => app(() => write("DELETE FROM app.blocks WHERE blocker_id=$1 AND blocked_id=$2", actor, target)),
      feedTarget: async (actor, target, reporting) => {
        const comment = target.kind === "feed_comment";
        const from = comment ? "app.feed_comments c JOIN app.feed_posts p ON p.id=c.post_id" : "app.feed_posts p";
        const subject = comment ? "c" : "p";
        const row = await one<{ author: string }>(`SELECT ${subject}.author_id author FROM ${from}
          WHERE ${subject}.id=$1 AND NOT ${subject}.is_hidden AND NOT p.is_hidden
          AND EXISTS (SELECT FROM app.users u WHERE u.id=${subject}.author_id AND NOT u.is_minor AND u.age_screened_at IS NOT NULL)
          AND EXISTS (SELECT FROM app.users u WHERE u.id=p.author_id AND NOT u.is_minor AND u.age_screened_at IS NOT NULL)
          AND NOT EXISTS (SELECT FROM app.blocks b
            WHERE (b.blocker_id IN (${subject}.author_id,p.author_id) AND b.blocked_id=$2)
                OR (NOT $3 AND b.blocker_id=$2 AND b.blocked_id IN (${subject}.author_id,p.author_id)))
          AND (p.author_id=$2 OR p.visibility='public'
            OR (p.visibility='followers' AND EXISTS (SELECT FROM app.follows f WHERE f.follower_id=$2 AND f.followee_id=p.author_id))
            OR (p.visibility='club' AND EXISTS (SELECT FROM app.club_memberships m
              WHERE m.club_id=p.club_id AND m.user_id=$2 AND m.status='active')))`, target.id, actor, reporting);
        return row?.author;
      },
      safetyReport: async (actor, target, reason, details) => (await app(() => one<{ id: string }>(`
        INSERT INTO app.reports (reporter_id,target_type,target_id,reason,details) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      actor, target.type, target.id, reason, details)))!.id,
    };
  }
}
